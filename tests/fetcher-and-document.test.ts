// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addFeed, db, updateSettings } from '../src/lib/storage/db';
import { FeedFetcher } from '../src/lib/fetcher/feed-fetcher';
import {
  getOrBuildArticleDocument,
  invalidateArticleDocumentCache,
} from '../src/lib/content/article-document';
import type { Article } from '../src/types';

const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  await Promise.all([
    db.feeds.clear(),
    db.articles.clear(),
    db.articleDocuments.clear(),
    db.settings.clear(),
  ]);
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => db.delete());

describe('FeedFetcher 304 conditional GET and retention anti-reimport', () => {
  it('stores ETag/Last-Modified and skips parsing on 304 Not Modified', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockResolvedValueOnce(
      new Response(
        '<rss><channel><title>Fast Feed</title><item><title>One</title><guid>1</guid></item></channel></rss>',
        {
          status: 200,
          headers: {
            ETag: '"v1"',
            'Last-Modified': 'Wed, 09 Dec 2026 00:00:00 GMT',
          },
        }
      )
    );

    const fetcher = new FeedFetcher();
    const feedId = await addFeed({
      url: 'https://fast.example/rss',
      title: 'Fast Feed',
      updateInterval: 30,
      lastFetchTime: 0,
      lastFetchStatus: 'pending',
      unreadCount: 0,
    });
    const feed1 = (await db.feeds.get(feedId))!;
    const res1 = await fetcher.updateFeedArticles(feed1);
    expect(res1.success).toBe(true);
    expect(res1.newArticlesCount).toBe(1);

    const updated = (await db.feeds.get(feedId))!;
    expect(updated.etag).toBe('"v1"');
    expect(updated.lastModified).toBe('Wed, 09 Dec 2026 00:00:00 GMT');

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    const res2 = await fetcher.updateFeedArticles(updated);
    expect(res2.success).toBe(true);
    expect(res2.newArticlesCount).toBe(0);
    const secondCallHeaders = new Headers((fetchMock.mock.calls[1][1] as RequestInit)?.headers);
    expect(secondCallHeaders.get('If-None-Match')).toBe('"v1"');
    expect(secondCallHeaders.get('If-Modified-Since')).toBe('Wed, 09 Dec 2026 00:00:00 GMT');
  });

  it('skips expired old articles on incremental refresh to avoid re-importing pruned items', async () => {
    await updateSettings({ articleRetentionDays: 30 });
    const oldDate = new Date(Date.now() - 90 * DAY_MS).toUTCString();
    const freshDate = new Date(Date.now() - 1000).toUTCString();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        `<rss><channel><title>Slow Blog</title>
          <item><title>Ancient</title><guid>old-1</guid><pubDate>${oldDate}</pubDate></item>
          <item><title>Recent</title><guid>new-1</guid><pubDate>${freshDate}</pubDate></item>
        </channel></rss>`
      )
    );

    const fetcher = new FeedFetcher();
    const feedId = await addFeed({
      url: 'https://slow.example/rss',
      title: 'Slow Blog',
      updateInterval: 30,
      lastFetchTime: Date.now() - 3600_000,
      lastFetchStatus: 'success',
      unreadCount: 0,
    });
    const feed = (await db.feeds.get(feedId))!;
    const res = await fetcher.updateFeedArticles(feed);
    expect(res.success).toBe(true);
    expect(res.newArticlesCount).toBe(1);
    const stored = await db.articles.where('feedId').equals(feedId).toArray();
    expect(stored.map(a => a.guid)).toEqual(['new-1']);
  });
});

describe('ArticleDocument LRU and IndexedDB reuse cache', () => {
  it('reuses stored ArticleDocument without rebuilding when content is unchanged and rebuilds when fullContent arrives', async () => {
    const baseArticle: Article = {
      id: 'doc-1',
      feedId: 'feed-1',
      title: 'Cached Article',
      link: 'https://example.com/cached',
      content: '<p>Initial body paragraph.</p>',
      pubDate: Date.now(),
      guid: 'doc-1',
      isRead: false,
      isStarred: false,
      createdAt: Date.now(),
    };

    const first = await getOrBuildArticleDocument(baseArticle);
    expect(first).not.toBeNull();
    expect(first!.rawSignature).toBeTruthy();

    // Clear memory LRU to test IndexedDB reuse path
    invalidateArticleDocumentCache(baseArticle.id);
    const reused = await getOrBuildArticleDocument(baseArticle);
    expect(reused?.contentHash).toBe(first?.contentHash);
    expect(reused?.createdAt).toBe(first?.createdAt);

    // Updating fullContent changes signature and rebuilds
    const expanded = await getOrBuildArticleDocument({
      ...baseArticle,
      fullContent: '<p>Initial body paragraph.</p><p>Much longer full text!</p>',
    });
    expect(expanded?.source).toBe('fullContent');
    expect(expanded?.contentHash).not.toBe(first?.contentHash);
  });
});
