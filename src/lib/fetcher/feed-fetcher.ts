import Dexie from 'dexie';
import type { Feed, RSSFeed, RSSItem, Article } from '@/types';
import { rssParser } from '../parser/rss-parser';
import { db, addArticles, addFeed, updateFeed, getEnabledFiltersByFeedId, getSettings } from '../storage/db';
import { applyFilters } from '../filter/engine';

export interface FetchResult {
  success: boolean;
  feed?: RSSFeed;
  newArticlesCount?: number;
  notModified?: boolean;
  error?: string;
}

export interface FetchFeedConditional {
  etag?: string;
  lastModified?: string;
}

export interface FetchedRSSFeed extends RSSFeed {
  notModified?: boolean;
  etag?: string;
  lastModified?: string;
}

const FEED_FETCH_TIMEOUT_MS = 15_000;
const FAVICON_FETCH_TIMEOUT_MS = 5_000;

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function getArticleGuidFromItem(item: RSSItem): string {
  const guid = item.guid?.trim();
  if (guid) return guid;

  const link = item.link?.trim();
  if (link) return link;

  if (item.title && item.pubDate) {
    return `${item.title.trim()}::${item.pubDate}`;
  }

  if (item.title) {
    return `${item.title.trim()}::${item.description?.slice(0, 50) || ''}`;
  }

  return crypto.randomUUID();
}

export function rssItemToArticle(
  item: RSSItem,
  feedId: string,
  guidOverride?: string
): Omit<Article, 'id' | 'createdAt'> {
  const pubDate = item.pubDate ? new Date(item.pubDate).getTime() : Date.now();

  return {
    feedId,
    title: item.title,
    link: item.link,
    description: item.description,
    content: item.content,
    author: item.author,
    pubDate: isNaN(pubDate) ? Date.now() : pubDate,
    guid: guidOverride || getArticleGuidFromItem(item),
    isRead: false,
    isStarred: false,
  };
}

function collectNewArticles(
  items: RSSItem[],
  feedId: string,
  seen = new Set<string>(),
  retentionCutoff?: number
) {
  const articles = [];
  for (const item of items) {
    const guid = getArticleGuidFromItem(item);
    if (seen.has(guid)) continue;
    seen.add(guid);

    // Skip explicitly dated items older than the retention window on incremental updates
    // so pruned legacy articles don't re-import as brand-new unread entries.
    if (retentionCutoff && item.pubDate) {
      const parsed = new Date(item.pubDate).getTime();
      if (!Number.isNaN(parsed) && parsed < retentionCutoff) {
        continue;
      }
    }

    articles.push(rssItemToArticle(item, feedId, guid));
  }
  return articles;
}

export class FeedFetcher {
  async fetchFeed(feedUrl: string, conditional?: FetchFeedConditional): Promise<FetchedRSSFeed> {
    try {
      const headers: Record<string, string> = {
        Accept: 'application/rss+xml, application/xml, text/xml, application/atom+xml',
      };
      if (conditional?.etag) headers['If-None-Match'] = conditional.etag;
      if (conditional?.lastModified) headers['If-Modified-Since'] = conditional.lastModified;

      const response = await fetchWithTimeout(feedUrl, { headers }, FEED_FETCH_TIMEOUT_MS);

      const etag = response.headers.get('etag') || undefined;
      const lastModified = response.headers.get('last-modified') || undefined;

      if (response.status === 304) {
        return {
          title: '',
          items: [],
          notModified: true,
          etag: etag ?? conditional?.etag,
          lastModified: lastModified ?? conditional?.lastModified,
        };
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const buffer = await response.arrayBuffer();
      const encoding =
        getCharsetFromContentType(response.headers.get('content-type')) ||
        detectXmlEncoding(buffer) ||
        'utf-8';

      let xmlText: string;
      try {
        xmlText = new TextDecoder(encoding).decode(buffer);
      } catch (err) {
        console.warn(`Decode with ${encoding} failed, fallback to utf-8`, err);
        xmlText = new TextDecoder('utf-8').decode(buffer);
      }

      const parsed = await rssParser.parse(xmlText);
      return {
        ...parsed,
        ...(etag ? { etag } : {}),
        ...(lastModified ? { lastModified } : {}),
      };
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Failed to fetch feed: ${error.message}`);
      }
      throw new Error('Failed to fetch feed: Unknown error');
    }
  }

  async subscribe(
    url: string,
    folderId?: string,
    fallback?: {
      title?: string;
      customTitle?: string;
      htmlUrl?: string;
      fullContentFetch?: boolean;
      updateInterval?: number;
      sortOrder?: number;
    }
  ) {
    const [rss, favicon] = await Promise.all([
      this.fetchFeed(url),
      this.getFeedFavicon(url),
    ]);
    return db.transaction('rw', db.feeds, db.articles, async () => {
      const feedId = await addFeed({
        url,
        folderId,
        favicon,
        customTitle: fallback?.customTitle?.trim() || undefined,
        title: fallback?.customTitle?.trim() || rss.title || fallback?.title || url,
        sortOrder: fallback?.sortOrder,
        description: rss.description,
        link: rss.link || fallback?.htmlUrl,
        fullContentFetch: fallback?.fullContentFetch ?? false,
        etag: rss.etag,
        lastModified: rss.lastModified,
        updateInterval: fallback?.updateInterval ?? 0,
        lastFetchTime: Date.now(),
        lastFetchStatus: 'success',
        unreadCount: 0,
      });
      const articles = collectNewArticles(rss.items, feedId);
      if (articles.length) {
        await addArticles(articles);
        await updateFeed(feedId, { unreadCount: articles.length });
      }
      return feedId;
    });
  }

  async updateFeedArticles(feed: Feed): Promise<FetchResult> {
    try {
      const conditional: FetchFeedConditional | undefined =
        feed.etag || feed.lastModified
          ? { etag: feed.etag, lastModified: feed.lastModified }
          : undefined;
      const rssFeed = conditional
        ? await this.fetchFeed(feed.url, conditional)
        : await this.fetchFeed(feed.url);

      if (rssFeed.notModified) {
        await db.transaction('rw', db.feeds, async () => {
          const current = await db.feeds.get(feed.id);
          if (!current || current.url !== feed.url) return;
          await updateFeed(feed.id, {
            lastFetchTime: Date.now(),
            lastFetchStatus: 'success',
            lastFetchError: undefined,
            ...(rssFeed.etag ? { etag: rssFeed.etag } : {}),
            ...(rssFeed.lastModified ? { lastModified: rssFeed.lastModified } : {}),
          });
        });
        return { success: true, notModified: true, newArticlesCount: 0 };
      }

      const settings = await getSettings().catch(() => null);
      const retentionCutoff =
        settings && settings.articleRetentionDays > 0 && feed.lastFetchTime > 0
          ? Date.now() - settings.articleRetentionDays * 24 * 60 * 60 * 1000
          : undefined;

      const newArticlesCount = await db.transaction('rw', db.feeds, db.articles, db.filters, async () => {
        const current = await db.feeds.get(feed.id);
        if (!current || current.url !== feed.url) return 0;

        // Fast index-only dedup via [feedId+guid] compound keys (avoids deserializing full article HTML)
        const [existingCount, guidKeys] = await Promise.all([
          db.articles.where('feedId').equals(feed.id).count(),
          db.articles
            .where('[feedId+guid]')
            .between([feed.id, Dexie.minKey], [feed.id, Dexie.maxKey])
            .keys(),
        ]);

        const seen = new Set<string>();
        let baseUnreadCount = current.unreadCount ?? 0;

        if (guidKeys.length === existingCount) {
          for (const key of guidKeys) {
            if (Array.isArray(key) && typeof key[1] === 'string') {
              seen.add(key[1]);
            }
          }
        } else {
          // Legacy fallback when rows lack guid: repair guid and recount unread accurately
          const existing = await db.articles.where('feedId').equals(feed.id).toArray();
          baseUnreadCount = 0;
          for (const article of existing) {
            let guid = article.guid?.trim() || article.link?.trim();
            if (!guid) {
              guid = crypto.randomUUID();
              await db.articles.update(article.id, { guid });
            } else if (!article.guid) {
              await db.articles.update(article.id, { guid });
            }
            seen.add(guid);
            if (!article.isRead) baseUnreadCount += 1;
          }
        }

        const fresh = collectNewArticles(rssFeed.items, feed.id, seen, retentionCutoff);
        const stored = fresh.length
          ? applyFilters(fresh, await getEnabledFiltersByFeedId(feed.id))
          : [];
        if (stored.length) await addArticles(stored);

        await updateFeed(feed.id, {
          ...(fresh.length
            ? {
                title: current.customTitle || rssFeed.title || current.title,
                description: rssFeed.description || current.description,
                link: rssFeed.link || current.link,
              }
            : {}),
          ...(rssFeed.etag ? { etag: rssFeed.etag } : {}),
          ...(rssFeed.lastModified ? { lastModified: rssFeed.lastModified } : {}),
          unreadCount: baseUnreadCount + stored.filter(article => !article.isRead).length,
          lastFetchTime: Date.now(),
          lastFetchStatus: 'success',
          lastFetchError: undefined,
        });
        return stored.length;
      });
      return { success: true, feed: rssFeed, newArticlesCount };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';

      await db.transaction('rw', db.feeds, async () => {
        if ((await db.feeds.get(feed.id))?.url === feed.url) {
          await updateFeed(feed.id, {
            lastFetchTime: Date.now(),
            lastFetchStatus: 'error',
            lastFetchError: errorMessage,
          });
        }
      });

      return {
        success: false,
        error: errorMessage,
      };
    }
  }

  async getFeedFavicon(feedUrl: string): Promise<string | undefined> {
    try {
      const url = new URL(feedUrl);
      const faviconUrl = `${url.protocol}//${url.host}/favicon.ico`;

      const response = await fetchWithTimeout(faviconUrl, { method: 'HEAD' }, FAVICON_FETCH_TIMEOUT_MS);
      if (response.ok) {
        return faviconUrl;
      }
    } catch {
      // Favicon is best-effort
    }
    return undefined;
  }
}

function getCharsetFromContentType(contentType: string | null): string | undefined {
  if (!contentType) return undefined;
  const match = /charset=([^;]+)/i.exec(contentType);
  if (!match) return undefined;
  return normalizeEncoding(match[1]);
}

function detectXmlEncoding(buffer: ArrayBuffer): string | undefined {
  // Decode a small slice as utf-8 to read the prolog; ascii survives even if actual charset differs.
  const sniffLength = Math.min(buffer.byteLength, 1024);
  const slice = buffer.slice(0, sniffLength);
  const text = new TextDecoder('utf-8', { fatal: false }).decode(slice);
  const match = /encoding=["']([^"']+)["']/i.exec(text);
  if (!match) return undefined;
  return normalizeEncoding(match[1]);
}

function normalizeEncoding(enc: string): string {
  const lower = enc.trim().toLowerCase();
  if (lower === 'gbk' || lower === 'gb2312') return 'gb18030';
  return lower || 'utf-8';
}

export const feedFetcher = new FeedFetcher();
