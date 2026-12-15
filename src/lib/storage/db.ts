import Dexie, { Table, type Transaction } from 'dexie';
import type {
  Feed,
  Article,
  Folder,
  FeedFilter,
  Settings,
  Digest,
  ArticleDocument,
  ArticleArtifact,
  ArticleProcessingJob,
  AIProviderSettings,
  FilterBy,
  SortBy,
} from '@/types';
import { extractExcerpt, getStartOfLocalDay } from '@/lib/utils';
import {
  POPUP_RECENT_SCAN_ARTICLES,
  POPUP_RECENT_TIME_WINDOW_DAYS,
  filterPopupUnreadCandidates,
  type PopupUnreadMode,
} from './popup-unread';

export {
  POPUP_RECENT_SCAN_ARTICLES,
  POPUP_RECENT_TIME_WINDOW_DAYS,
  type PopupUnreadMode,
} from './popup-unread';

export class RSSDatabase extends Dexie {
  feeds!: Table<Feed, string>;
  articles!: Table<Article, string>;
  folders!: Table<Folder, string>;
  filters!: Table<FeedFilter, string>;
  settings!: Table<Settings, number>;
  digests!: Table<Digest, string>;
  articleDocuments!: Table<ArticleDocument, string>;
  articleArtifacts!: Table<ArticleArtifact, string>;
  processingJobs!: Table<ArticleProcessingJob, string>;


  constructor() {
    super('RSSReaderDB');

    this.version(1).stores({
      feeds: 'id, url, folderId, lastFetchTime, unreadCount',
      articles: 'id, feedId, pubDate, isRead, isStarred, [feedId+isRead], [feedId+pubDate]',
      folders: 'id, parentId, order',
      filters: 'id, feedId, enabled',
      settings: '++id',
    });

    this.version(2).stores({
      articles: 'id, feedId, pubDate, isRead, isStarred, [feedId+isRead], [feedId+pubDate], [isStarred+starredAt]',
    });

    const upgradeSettings = async (transaction: Transaction) => {
      const settings = transaction.table('settings');
      for (const row of await settings.toArray()) {
        await settings.update(row.id, normalizeSettings(row));
      }
    };
    this.version(3).stores({}).upgrade(upgradeSettings);
    this.version(4).stores({ digests: 'id, date, generatedAt' }).upgrade(upgradeSettings);
    for (const version of [5, 6, 7]) {
      this.version(version).stores({}).upgrade(upgradeSettings);
    }
    this.version(8).stores({
      articleDocuments: 'articleId, contentHash, updatedAt',
      articleArtifacts: 'id, articleId, kind, status, updatedAt, [articleId+kind]',
      processingJobs: 'id, articleId, type, status, updatedAt, [status+updatedAt]',
    }).upgrade(upgradeSettings);
    this.version(9).stores({}).upgrade(upgradeSettings);
    this.version(10).stores({
      articles: 'id, feedId, pubDate, isRead, isStarred, starredAt, [feedId+isRead], [feedId+pubDate], [isStarred+starredAt], [feedId+guid]',
    }).upgrade(async (transaction) => {
      await upgradeSettings(transaction);
      const articles = transaction.table('articles');
      await articles.toCollection().modify((article: Article) => {
        if (article.isStarred && article.starredAt == null) {
          article.starredAt = article.pubDate || Date.now();
        }
        if (!article.guid) {
          article.guid = article.link?.trim() || article.id;
        }
      });
    });
    // v11：默认全文抓取改为关闭。历史设置里可能存着 true，这里一次性关掉；
    // 之后用户仍可在设置/单源里重新开启。
    this.version(11).stores({}).upgrade(async (transaction) => {
      await upgradeSettings(transaction);
      await transaction
        .table('settings')
        .toCollection()
        .modify((settings: { autoFetchFullContent?: boolean }) => {
          settings.autoFetchFullContent = false;
        });
    });
  }
}

export const db = new RSSDatabase();

const defaultSettings = {
  language: 'zh' as const,
  theme: 'auto' as const,
  defaultUpdateInterval: 30,
  enableNotifications: true,
  maxArticlesPerFeed: 500,
  articleRetentionDays: 30,
  openLinksInNewTab: true,
  markAsReadOnScroll: true,
  removeScrollReadInUnreadMode: false,
  fontSize: 'medium' as const,
  fontFamily: 'editorial-serif',
  contentWidth: 'standard' as const,
  compactView: false,
  showFeedIcons: true,
  enableKeyboardShortcuts: true,
  defaultArticleFilter: 'unread' as const,
  enableTranslation: false,
  translationProvider: 'google' as const,
  translationTargetLanguage: 'zh-CN',
  translationSourceLanguage: '',
  translationAutoFetch: false,
  aiAutoTranslateTitles: false,
  aiTitleTranslationBatchLimit: 40,
  bodyTranslationProvider: 'ai' as const,
  defaultTranslationView: 'original' as const,
  enableAI: false,
  disableDailyDigest: false,
  aiApiEndpoint: 'https://api.openai.com/v1',
  aiApiKey: '',
  aiModel: 'gpt-4o-2024-11-20',
  aiPrimaryProviderId: 'primary',
  aiPrimaryProviderName: '主服务商',
  aiFallbackProviders: [] as AIProviderSettings[],
  aiAutoSummarize: false,
  aiAutoDigest: true,
  aiAttentionAnalysisEnabled: true,
  aiAutoAnalyzeOnOpen: false,
  showAttentionHighlights: true,
  showArticleQuality: true,
  autoFetchFullContent: false,
  popupUnreadMode: 'all' as const,
  popupRecentCount: POPUP_RECENT_SCAN_ARTICLES,
  popupRecentDays: POPUP_RECENT_TIME_WINDOW_DAYS,
  experimentalSidebarTree: false,
  experimentalDownloads: false,
  experimentalSidebarColors: false,
  articleTitleLines: 1 as const,
  articleExcerptLines: 2 as const,
};

function normalizeProviderId(value: unknown, fallback: string, usedIds: Set<string>): string {
  const base = typeof value === 'string' && value.trim() ? value.trim() : fallback;
  let id = base;
  let suffix = 2;
  while (usedIds.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }
  usedIds.add(id);
  return id;
}

export function normalizeAIProviderSettings(
  providers: unknown,
  primaryId = 'primary'
): AIProviderSettings[] {
  if (!Array.isArray(providers)) return [];
  const usedIds = new Set([primaryId]);
  return providers.flatMap((provider, index) => {
    if (!provider || typeof provider !== 'object' || Array.isArray(provider)) return [];
    const candidate = provider as Partial<AIProviderSettings>;
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
    const endpoint = typeof candidate.endpoint === 'string' ? candidate.endpoint.trim() : '';
    const apiKey = typeof candidate.apiKey === 'string' ? candidate.apiKey.trim() : '';
    const model = typeof candidate.model === 'string' ? candidate.model.trim() : '';
    if (!name || !endpoint || !apiKey || !model) return [];
    return [{
      id: normalizeProviderId(candidate.id, `fallback-${index + 1}`, usedIds),
      name,
      endpoint,
      apiKey,
      model,
      enabled: candidate.enabled !== false,
    }];
  });
}

export function normalizeSettings(partial: Partial<Settings>): Settings {
  const primaryId = typeof partial.aiPrimaryProviderId === 'string' && partial.aiPrimaryProviderId.trim()
    ? partial.aiPrimaryProviderId.trim()
    : defaultSettings.aiPrimaryProviderId;
  return {
    ...defaultSettings,
    ...partial,
    aiApiEndpoint: typeof partial.aiApiEndpoint === 'string'
      ? partial.aiApiEndpoint.trim()
      : defaultSettings.aiApiEndpoint,
    aiApiKey: typeof partial.aiApiKey === 'string' ? partial.aiApiKey.trim() : '',
    aiModel: typeof partial.aiModel === 'string' ? partial.aiModel.trim() : defaultSettings.aiModel,
    aiPrimaryProviderId: primaryId,
    aiPrimaryProviderName: typeof partial.aiPrimaryProviderName === 'string' && partial.aiPrimaryProviderName.trim()
      ? partial.aiPrimaryProviderName.trim()
      : defaultSettings.aiPrimaryProviderName,
    aiFallbackProviders: normalizeAIProviderSettings(partial.aiFallbackProviders, primaryId),
    aiAutoDigest: partial.aiAutoDigest ?? defaultSettings.aiAutoDigest,
    popupUnreadMode:
      partial.popupUnreadMode === 'all' ||
      partial.popupUnreadMode === 'time' ||
      partial.popupUnreadMode === 'count'
        ? partial.popupUnreadMode
        : defaultSettings.popupUnreadMode,
    popupRecentCount:
      typeof partial.popupRecentCount === 'number' &&
      Number.isFinite(partial.popupRecentCount) &&
      partial.popupRecentCount > 0
        ? Math.round(partial.popupRecentCount)
        : defaultSettings.popupRecentCount,
    popupRecentDays:
      typeof partial.popupRecentDays === 'number' &&
      Number.isFinite(partial.popupRecentDays) &&
      partial.popupRecentDays > 0
        ? Math.round(partial.popupRecentDays)
        : defaultSettings.popupRecentDays,
    experimentalSidebarTree: partial.experimentalSidebarTree === true,
    experimentalDownloads: partial.experimentalDownloads === true,
    experimentalSidebarColors: partial.experimentalSidebarColors === true,
    disableDailyDigest: partial.disableDailyDigest === true,
  };
}

// Initialize default settings
export async function initializeSettings(): Promise<void> {
  const count = await db.settings.count();
  if (count === 0) {
    await db.settings.add({ ...defaultSettings });
  }
}

/** 将所有设置恢复为默认值，返回恢复后的设置 */
export async function resetSettings(): Promise<Settings> {
  const defaults = normalizeSettings({});
  const existing = await db.settings.toArray();
  if (existing.length > 0) {
    await db.settings.put({
      ...defaults,
      id: (existing[0] as Settings & { id: number }).id,
    } as Settings & { id: number });
  } else {
    await db.settings.add(defaults);
  }
  return defaults;
}

// Feed operations
export async function addFeed(feed: Omit<Feed, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> {
  const now = Date.now();
  const id = crypto.randomUUID();
  await db.feeds.add({
    ...feed,
    sortOrder: feed.sortOrder ?? now,
    id,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

export async function updateFeed(id: string, updates: Partial<Feed>): Promise<void> {
  await db.feeds.update(id, {
    ...updates,
    updatedAt: Date.now(),
  });
}

export async function updateFeedSortOrders(
  orders: { id: string; sortOrder: number }[]
): Promise<void> {
  await db.transaction('rw', db.feeds, async () => {
    for (const { id, sortOrder } of orders) {
      await db.feeds.update(id, {
        sortOrder,
        updatedAt: Date.now(),
      });
    }
  });
}

export async function deleteFeed(id: string): Promise<void> {
  const articleIds = await db.articles.where('feedId').equals(id).primaryKeys();
  await db.transaction(
    'rw',
    [db.feeds, db.articles, db.articleDocuments, db.articleArtifacts, db.processingJobs],
    async () => {
      await db.feeds.delete(id);
      await db.articles.where('feedId').equals(id).delete();
      if (articleIds.length > 0) {
        await db.articleDocuments.where('articleId').anyOf(articleIds).delete();
        await db.articleArtifacts.where('articleId').anyOf(articleIds).delete();
        await db.processingJobs.where('articleId').anyOf(articleIds).delete();
      }
    }
  );
}

export async function getFeedByUrl(url: string): Promise<Feed | undefined> {
  return await db.feeds.where('url').equals(url).first();
}

export async function getAllFeeds(): Promise<Feed[]> {
  return await db.feeds.toArray();
}

export async function getFeedsByFolder(folderId?: string): Promise<Feed[]> {
  if (folderId === undefined) {
    return db.feeds.filter(feed => feed.folderId == null).toArray();
  }
  return await db.feeds.where('folderId').equals(folderId).toArray();
}

/** 返回某文件夹及其所有子孙文件夹里的订阅源。 */
export async function getFeedsByFolderTree(folderId: string): Promise<Feed[]> {
  const folders = await db.folders.toArray();
  const folderIds = new Set<string>([folderId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (folder.parentId && folderIds.has(folder.parentId) && !folderIds.has(folder.id)) {
        folderIds.add(folder.id);
        grew = true;
      }
    }
  }
  return db.feeds.filter(feed => !!feed.folderId && folderIds.has(feed.folderId)).toArray();
}

// Article operations
export async function addArticles(articles: Omit<Article, 'id' | 'createdAt'>[]): Promise<void> {
  const now = Date.now();
  await db.articles.bulkAdd(
    articles.map(article => ({
      ...article,
      starredAt: article.isStarred ? (article.starredAt ?? now) : undefined,
      id: crypto.randomUUID(),
      createdAt: now,
    }))
  );
}

export async function saveArticleDocument(document: ArticleDocument): Promise<void> {
  const existing = await db.articleDocuments.get(document.articleId);
  await db.articleDocuments.put({
    ...document,
    createdAt: existing?.createdAt ?? document.createdAt,
    updatedAt: Date.now(),
  });
}

export async function getArticleArtifacts(articleId: string): Promise<ArticleArtifact[]> {
  return db.articleArtifacts.where('articleId').equals(articleId).toArray();
}

export async function markArticleAsRead(id: string, isRead = true) {
  return db.transaction('rw', db.articles, db.feeds, async () => {
    const article = await db.articles.get(id);
    if (!article) return;
    const feed = await db.feeds.get(article.feedId);
    let unreadCount = feed?.unreadCount ?? 0;
    let readAt = article.readAt;
    if (article.isRead !== isRead) {
      readAt = isRead ? Date.now() : undefined;
      await db.articles.update(id, { isRead, readAt });
      unreadCount = Math.max(0, unreadCount + (isRead ? -1 : 1));
      await db.feeds.update(article.feedId, { unreadCount });
    }
    return { feedId: article.feedId, readAt, unreadCount };
  });
}

export async function recalcFeedUnreadCount(feedId: string): Promise<number> {
  return db.transaction('rw', db.feeds, db.articles, async () => {
    const unreadCount = await db.articles.where('feedId').equals(feedId)
      .and(article => article.isRead === false).count();
    await db.feeds.update(feedId, { unreadCount });
    return unreadCount;
  });
}

export async function recalcAllFeedUnreadCounts(): Promise<void> {
  const feeds = await db.feeds.toArray();
  await Promise.all(feeds.map(feed => recalcFeedUnreadCount(feed.id)));
}

export async function bulkUpdateArticlesReadStatus(
  articles: Article[],
  isRead: boolean
): Promise<Map<string, number>> {
  return db.transaction('rw', db.articles, db.feeds, async () => {
    const ids = [...new Set(articles.map(article => article.id))];
    const stored = await db.articles.bulkGet(ids);
    const feedIds = new Set<string>();
    const readAt = isRead ? Date.now() : undefined;
    const updates = stored.flatMap(article => {
      if (!article) return [];
      feedIds.add(article.feedId);
      return article.isRead === isRead ? [] : [{ key: article.id, changes: { isRead, readAt } }];
    });
    await db.articles.bulkUpdate(updates);
    const counts = new Map<string, number>();
    for (const feedId of feedIds) counts.set(feedId, await recalcFeedUnreadCount(feedId));
    return counts;
  });
}

export async function getArticlesByFeed(
  feedId: string,
  options?: { limit?: number; offset?: number; unreadOnly?: boolean }
): Promise<Article[]> {
  let collection;

  if (options?.unreadOnly) {
    collection = db.articles
      .where('feedId').equals(feedId)
      .and(article => article.isRead === false);
  } else {
    collection = db.articles.where('feedId').equals(feedId);
  }

  const articles = await collection.reverse().sortBy('pubDate');

  if (options?.limit) {
    const start = options.offset || 0;
    return articles.slice(start, start + options.limit);
  }

  return articles;
}

/** Returns articles from multiple feeds, merged and sorted by pubDate desc (or starredAt when starredOnly). */
export async function getArticlesByFeedIds(
  feedIds: string[],
  options?: { unreadOnly?: boolean; starredOnly?: boolean }
): Promise<Article[]> {
  if (feedIds.length === 0) return [];

  let collection = db.articles.where('feedId').anyOf(feedIds);
  if (options?.unreadOnly) {
    collection = collection.and(article => article.isRead === false);
  }
  if (options?.starredOnly) {
    collection = collection.and(article => article.isStarred === true);
    const articles = await collection.reverse().sortBy('starredAt');
    return articles;
  }
  return collection.reverse().sortBy('pubDate');
}

export async function getPopupUnreadArticles(
  limit: number,
  mode: PopupUnreadMode = 'all',
  recentCount = POPUP_RECENT_SCAN_ARTICLES,
  recentDays = POPUP_RECENT_TIME_WINDOW_DAYS
): Promise<Article[]> {
  if (limit <= 0) return [];

  const now = Date.now();

  if (mode === 'time') {
    const cutoff = now - recentDays * 24 * 60 * 60 * 1000;
    const windowed = await db.articles.where('pubDate').aboveOrEqual(cutoff).toArray();
    return filterPopupUnreadCandidates(windowed, 'time', now, recentCount, recentDays).slice(0, limit);
  }

  if (mode === 'count') {
    // 只扫最近 N 篇，因此需要先按时间取这批再筛未读
    const recent = await db.articles.orderBy('pubDate').reverse().limit(recentCount).toArray();
    return filterPopupUnreadCandidates(recent, 'count', now, recentCount).slice(0, limit);
  }

  return db.articles
    .orderBy('pubDate')
    .reverse()
    .filter(article => article.isRead === false)
    .limit(limit)
    .toArray();
}

/** 兼容旧调用：等价于「全部未读」模式。 */
export function getRecentUnreadArticles(limit: number): Promise<Article[]> {
  return getPopupUnreadArticles(limit, 'all');
}

export interface ArticleQueryScope {
  feedId?: string;
  folderId?: string;
  feedIds?: string[];
  filterBy: FilterBy;
  sortBy?: SortBy;
  searchQuery?: string;
  feedTitleMap?: Map<string, string>;
}

export interface ArticleQueryPagination {
  offset?: number;
  limit?: number;
}

export interface ArticleQueryResult {
  items: Article[];
  hasMore: boolean;
}

function matchesSearchQuery(
  article: Article,
  normalizedQuery: string,
  feedTitleMap?: Map<string, string>
): boolean {
  if (!normalizedQuery) return true;
  if (article.title?.toLowerCase().includes(normalizedQuery)) return true;
  if (article.author?.toLowerCase().includes(normalizedQuery)) return true;
  const feedTitle = feedTitleMap?.get(article.feedId);
  if (feedTitle && feedTitle.toLowerCase().includes(normalizedQuery)) return true;
  if (article.tags?.some(tag => tag.toLowerCase().includes(normalizedQuery))) return true;
  if (article.summary?.text?.toLowerCase().includes(normalizedQuery)) return true;
  if (article.summary?.tags?.some(tag => tag.toLowerCase().includes(normalizedQuery))) return true;
  const snippet = extractExcerpt(article.description || article.content || '', 600);
  return snippet.toLowerCase().includes(normalizedQuery);
}

function matchesFilter(article: Article, filterBy: FilterBy, todayStart: number): boolean {
  switch (filterBy) {
    case 'unread':
      return article.isRead === false;
    case 'starred':
      return article.isStarred === true;
    case 'today':
      return article.pubDate >= todayStart;
    case 'all':
    default:
      return true;
  }
}

function sortArticleList(
  list: Article[],
  sortBy: SortBy,
  filterBy: FilterBy,
  feedTitleMap?: Map<string, string>
): Article[] {
  const copy = [...list];
  switch (sortBy) {
    case 'date-asc':
      return copy.sort((a, b) => a.pubDate - b.pubDate);
    case 'title':
      return copy.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    case 'feed':
      return copy.sort((a, b) => {
        const fa = feedTitleMap?.get(a.feedId) || a.feedId;
        const fb = feedTitleMap?.get(b.feedId) || b.feedId;
        const cmp = fa.localeCompare(fb);
        return cmp !== 0 ? cmp : b.pubDate - a.pubDate;
      });
    case 'date-desc':
    default:
      if (filterBy === 'starred') {
        return copy.sort((a, b) => (b.starredAt ?? b.pubDate) - (a.starredAt ?? a.pubDate));
      }
      return copy.sort((a, b) => b.pubDate - a.pubDate);
  }
}

async function resolveScopeFeedIds(scope: ArticleQueryScope): Promise<string[] | undefined> {
  if (scope.feedId) return [scope.feedId];
  if (scope.feedIds) return scope.feedIds;
  if (scope.folderId) {
    const feeds = await getFeedsByFolderTree(scope.folderId);
    return feeds.map(feed => feed.id);
  }
  return undefined;
}

export async function queryArticles(
  scope: ArticleQueryScope,
  pagination: ArticleQueryPagination = {}
): Promise<ArticleQueryResult> {
  const offset = Math.max(0, pagination.offset ?? 0);
  const limit = Math.max(1, pagination.limit ?? 120);
  const sortBy: SortBy = scope.sortBy ?? 'date-desc';
  const normalizedQuery = scope.searchQuery?.trim().toLowerCase() ?? '';
  const todayStart = getStartOfLocalDay();

  // Fast index-driven paths when sorting by date and no search query
  const canUseDirectIndexOrder =
    !normalizedQuery &&
    (sortBy === 'date-desc' || sortBy === 'date-asc') &&
    !scope.folderId &&
    !scope.feedIds;

  if (canUseDirectIndexOrder) {
    const descending = sortBy === 'date-desc';
    let collection;

    if (scope.feedId) {
      collection = db.articles
        .where('[feedId+pubDate]')
        .between([scope.feedId, Dexie.minKey], [scope.feedId, Dexie.maxKey]);
      if (descending) collection = collection.reverse();
      if (scope.filterBy !== 'all') {
        collection = collection.filter(article => matchesFilter(article, scope.filterBy, todayStart));
      }
    } else if (scope.filterBy === 'starred') {
      collection = db.articles.orderBy('starredAt');
      if (descending) collection = collection.reverse();
    } else if (scope.filterBy === 'today') {
      collection = db.articles.where('pubDate').aboveOrEqual(todayStart);
      if (descending) collection = collection.reverse();
    } else {
      collection = db.articles.orderBy('pubDate');
      if (descending) collection = collection.reverse();
      if (scope.filterBy === 'unread') {
        collection = collection.filter(article => article.isRead === false);
      }
    }

    const rows = await collection.offset(offset).limit(limit + 1).toArray();
    return {
      items: rows.slice(0, limit),
      hasMore: rows.length > limit,
    };
  }

  // Scoped path (folder, search, title/feed sort)
  const scopedFeedIds = await resolveScopeFeedIds(scope);
  if (scopedFeedIds && scopedFeedIds.length === 0) {
    return { items: [], hasMore: false };
  }

  let baseCollection;
  if (scopedFeedIds && scopedFeedIds.length === 1) {
    baseCollection = db.articles
      .where('[feedId+pubDate]')
      .between([scopedFeedIds[0], Dexie.minKey], [scopedFeedIds[0], Dexie.maxKey])
      .reverse();
  } else if (scopedFeedIds) {
    baseCollection = db.articles.where('feedId').anyOf(scopedFeedIds);
  } else if (scope.filterBy === 'starred') {
    baseCollection = db.articles.orderBy('starredAt').reverse();
  } else if (scope.filterBy === 'today') {
    baseCollection = db.articles.where('pubDate').aboveOrEqual(todayStart).reverse();
  } else {
    baseCollection = db.articles.orderBy('pubDate').reverse();
  }

  // Fast streaming exit when date-desc with search query and global/single-feed index order
  if (
    normalizedQuery &&
    sortBy === 'date-desc' &&
    (!scopedFeedIds || scopedFeedIds.length === 1)
  ) {
    const matched: Article[] = [];
    const targetCount = offset + limit + 1;
    await baseCollection
      .filter(
        article =>
          matchesFilter(article, scope.filterBy, todayStart) &&
          matchesSearchQuery(article, normalizedQuery, scope.feedTitleMap)
      )
      .limit(targetCount)
      .each(article => {
        matched.push(article);
      });
    return {
      items: matched.slice(offset, offset + limit),
      hasMore: matched.length > offset + limit,
    };
  }

  const allMatched = await baseCollection
    .filter(
      article =>
        matchesFilter(article, scope.filterBy, todayStart) &&
        matchesSearchQuery(article, normalizedQuery, scope.feedTitleMap)
    )
    .toArray();

  const sorted = sortArticleList(allMatched, sortBy, scope.filterBy, scope.feedTitleMap);
  return {
    items: sorted.slice(offset, offset + limit),
    hasMore: sorted.length > offset + limit,
  };
}

export async function getStarredCount(): Promise<number> {
  return db.articles.orderBy('starredAt').count();
}

/**
 * 每个订阅源最新一篇文章的发布时间。
 *
 * 用 [feedId+pubDate] 复合索引逐个源取最后一条，而不是把全部文章读进内存
 * 再分组 —— 库里有几十万篇文章时，后者会直接把标签页卡死。
 */
export async function getLatestArticleTimes(): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const feedIds = (await db.feeds.toArray()).map(feed => feed.id);

  for (const feedId of feedIds) {
    const latest = await db.articles
      .where('[feedId+pubDate]')
      .between([feedId, Dexie.minKey], [feedId, Dexie.maxKey])
      .last();
    if (latest) result.set(feedId, latest.pubDate);
  }

  return result;
}

export async function getTodayCount(): Promise<number> {
  return db.articles.where('pubDate').aboveOrEqual(getStartOfLocalDay()).count();
}

export interface StorageSummary {
  totalArticles: number;
  starredArticles: number;
  estimatedBytes: number;
  oldestPubDate?: number;
  newestPubDate?: number;
}

export async function getStorageSummary(): Promise<StorageSummary> {
  const [totalArticles, starredArticles, oldest, newest, estimate] = await Promise.all([
    db.articles.count(),
    db.articles.orderBy('starredAt').count(),
    db.articles.orderBy('pubDate').first(),
    db.articles.orderBy('pubDate').last(),
    typeof navigator !== 'undefined' && navigator.storage?.estimate
      ? navigator.storage.estimate().catch(() => undefined)
      : Promise.resolve(undefined),
  ]);

  const estimatedBytes =
    typeof estimate?.usage === 'number' && estimate.usage > 0
      ? estimate.usage
      : totalArticles * 2048;

  return {
    totalArticles,
    starredArticles,
    estimatedBytes,
    oldestPubDate: oldest?.pubDate,
    newestPubDate: newest?.pubDate,
  };
}

export async function markScopeArticlesReadStatus(
  scope: ArticleQueryScope,
  isRead: boolean
): Promise<{ changedIds: string[]; feedUnreadCounts: Map<string, number> }> {
  const scopedFeedIds = await resolveScopeFeedIds(scope);
  if (scopedFeedIds && scopedFeedIds.length === 0) {
    return { changedIds: [], feedUnreadCounts: new Map() };
  }
  const normalizedQuery = scope.searchQuery?.trim().toLowerCase() ?? '';
  const todayStart = getStartOfLocalDay();

  return db.transaction('rw', db.articles, db.feeds, async () => {
    let collection;
    if (scopedFeedIds && scopedFeedIds.length === 1) {
      collection = db.articles.where('feedId').equals(scopedFeedIds[0]);
    } else if (scopedFeedIds) {
      collection = db.articles.where('feedId').anyOf(scopedFeedIds);
    } else if (scope.filterBy === 'starred') {
      collection = db.articles.orderBy('starredAt');
    } else if (scope.filterBy === 'today') {
      collection = db.articles.where('pubDate').aboveOrEqual(todayStart);
    } else {
      collection = db.articles.toCollection();
    }

    const targets = await collection
      .filter(
        article =>
          article.isRead !== isRead &&
          matchesFilter(article, scope.filterBy, todayStart) &&
          matchesSearchQuery(article, normalizedQuery, scope.feedTitleMap)
      )
      .toArray();

    if (targets.length === 0) {
      return { changedIds: [], feedUnreadCounts: new Map<string, number>() };
    }

    const readAt = isRead ? Date.now() : undefined;
    const changedIds: string[] = [];
    const affectedFeeds = new Set<string>();
    const updates = targets.map(article => {
      changedIds.push(article.id);
      affectedFeeds.add(article.feedId);
      return { key: article.id, changes: { isRead, readAt } };
    });

    await db.articles.bulkUpdate(updates);
    const feedUnreadCounts = new Map<string, number>();
    for (const feedId of affectedFeeds) {
      feedUnreadCounts.set(feedId, await recalcFeedUnreadCount(feedId));
    }
    return { changedIds, feedUnreadCounts };
  });
}

export async function restoreArticlesReadStatus(
  articleIds: string[],
  isRead: boolean
): Promise<Map<string, number>> {
  if (articleIds.length === 0) return new Map();
  return db.transaction('rw', db.articles, db.feeds, async () => {
    const uniqueIds = [...new Set(articleIds)];
    const stored = await db.articles.bulkGet(uniqueIds);
    const affectedFeeds = new Set<string>();
    const readAt = isRead ? Date.now() : undefined;
    const updates = stored.flatMap(article => {
      if (!article) return [];
      affectedFeeds.add(article.feedId);
      return article.isRead === isRead ? [] : [{ key: article.id, changes: { isRead, readAt } }];
    });
    if (updates.length > 0) {
      await db.articles.bulkUpdate(updates);
    }
    const feedUnreadCounts = new Map<string, number>();
    for (const feedId of affectedFeeds) {
      feedUnreadCounts.set(feedId, await recalcFeedUnreadCount(feedId));
    }
    return feedUnreadCounts;
  });
}

async function deleteArticlesCascade(articleIds: string[]): Promise<number> {
  const uniqueIds = [...new Set(articleIds)];
  if (uniqueIds.length === 0) return 0;

  return db.transaction(
    'rw',
    [db.articles, db.feeds, db.articleDocuments, db.articleArtifacts, db.processingJobs],
    async () => {
      const existing = await db.articles.bulkGet(uniqueIds);
      const affectedFeeds = new Set<string>();
      const idsToDelete: string[] = [];
      for (const article of existing) {
        if (!article) continue;
        idsToDelete.push(article.id);
        affectedFeeds.add(article.feedId);
      }
      if (idsToDelete.length === 0) return 0;

      await db.articles.bulkDelete(idsToDelete);
      await db.articleDocuments.where('articleId').anyOf(idsToDelete).delete();
      await db.articleArtifacts.where('articleId').anyOf(idsToDelete).delete();
      await db.processingJobs.where('articleId').anyOf(idsToDelete).delete();

      for (const feedId of affectedFeeds) {
        await recalcFeedUnreadCount(feedId);
      }
      return idsToDelete.length;
    }
  );
}

export async function deleteOldArticles(
  retentionDays: number,
  options?: { keepUnread?: boolean }
): Promise<number> {
  const cutoffDate = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const keepUnread = options?.keepUnread === true;
  const candidates = await db.articles
    .where('pubDate')
    .below(cutoffDate)
    .and(article => !article.isStarred && (!keepUnread || article.isRead === true))
    .primaryKeys();

  return deleteArticlesCascade(candidates);
}

/**
 * Automatic background retention enforcement.
 * Only prunes read & unstarred articles to preserve unread backlog and starred saves.
 */
export async function enforceRetentionPolicy(): Promise<number> {
  const settings = await getSettings();
  const idsToDelete = new Set<string>();

  if (settings.articleRetentionDays > 0) {
    const cutoffDate = Date.now() - settings.articleRetentionDays * 24 * 60 * 60 * 1000;
    const expiredIds = await db.articles
      .where('pubDate')
      .below(cutoffDate)
      .and(article => article.isRead === true && !article.isStarred)
      .primaryKeys();
    for (const id of expiredIds) idsToDelete.add(id);
  }

  if (settings.maxArticlesPerFeed > 0) {
    const feeds = await db.feeds.toArray();
    for (const feed of feeds) {
      const count = await db.articles.where('feedId').equals(feed.id).count();
      if (count <= settings.maxArticlesPerFeed) continue;
      let keptCount = 0;
      await db.articles
        .where('[feedId+pubDate]')
        .between([feed.id, Dexie.minKey], [feed.id, Dexie.maxKey])
        .reverse()
        .each(article => {
          if (idsToDelete.has(article.id)) return;
          if (keptCount < settings.maxArticlesPerFeed) {
            keptCount += 1;
            return;
          }
          if (article.isRead === true && !article.isStarred) {
            idsToDelete.add(article.id);
          }
        });
    }
  }

  return deleteArticlesCascade(Array.from(idsToDelete));
}

const UNREAD_RECONCILE_FLAG = 'chrome-rss-unread-reconciled-v10';

export async function reconcileUnreadCountsOnce(): Promise<boolean> {
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(UNREAD_RECONCILE_FLAG) === '1') {
      return false;
    }
  } catch {
    // ignore storage errors
  }

  await recalcAllFeedUnreadCounts();

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(UNREAD_RECONCILE_FLAG, '1');
    }
  } catch {
    // ignore storage errors
  }
  return true;
}

// Folder operations
export async function addFolder(folder: Omit<Folder, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> {
  const now = Date.now();
  const id = crypto.randomUUID();
  // 同级末尾序号：嵌套文件夹必须按父级分别统计
  const maxOrder = await db.folders
    .filter(f => (f.parentId ?? undefined) === (folder.parentId ?? undefined))
    .count();
  await db.folders.add({
    ...folder,
    // 保留调用方传入的 parentId，否则嵌套文件夹会被压平到顶层
    parentId: folder.parentId ?? undefined,
    order: folder.order ?? maxOrder,
    isExpanded: folder.isExpanded ?? true,
    id,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

export async function updateFolder(id: string, updates: Partial<Folder>): Promise<void> {
  await db.folders.update(id, {
    ...updates,
    updatedAt: Date.now(),
  });
}

export async function deleteFolder(id: string): Promise<void> {
  const folder = await db.folders.get(id);
  const parentId = folder?.parentId;
  // 删除父文件夹时，子文件夹和直属订阅源上提到它的父级，避免整棵子树消失
  await db.folders.where('parentId').equals(id).modify({ parentId });
  await db.folders.delete(id);
  await db.feeds.where('folderId').equals(id).modify({ folderId: parentId });
}

/** Returns every folder, including nested ones, ordered by order. */
export async function getAllFolders(): Promise<Folder[]> {
  const all = await db.folders.toArray();
  return all.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/** Returns only root folders (parentId undefined), ordered by order. */
export async function getRootFolders(): Promise<Folder[]> {
  const all = await getAllFolders();
  return all
    .filter(f => f.parentId == null || f.parentId === undefined)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/** Moves a feed to a folder (or root when folderId is undefined), recalculates sortOrder. */
export async function moveFeedToFolder(
  feedId: string,
  folderId?: string
): Promise<void> {
  const feed = await db.feeds.get(feedId);
  if (!feed) return;

  await db.feeds.update(feedId, {
    folderId: folderId ?? undefined,
    updatedAt: Date.now(),
  });

  const feedsInTarget = await getFeedsByFolder(folderId);
  const sorted = [...feedsInTarget].sort(
    (a, b) => (a.sortOrder ?? a.createdAt) - (b.sortOrder ?? b.createdAt)
  );

  const updates = sorted.map((f, i) => ({
    id: f.id,
    sortOrder: i + 1,
  }));
  await updateFeedSortOrders(updates);
}

/** Reorders root folders by the given id array. */
export async function reorderFolders(orderedIds: string[]): Promise<void> {
  await db.transaction('rw', db.folders, async () => {
    for (let i = 0; i < orderedIds.length; i++) {
      await db.folders.update(orderedIds[i], {
        order: i,
        updatedAt: Date.now(),
      });
    }
  });
}

// Settings operations
export async function getSettings(): Promise<Settings> {
  const settings = await db.settings.toArray();
  if (settings.length === 0) {
    await initializeSettings();
    return (await db.settings.toArray())[0];
  }
  return normalizeSettings(settings[0]);
}

export async function updateSettings(updates: Partial<Settings>): Promise<void> {
  const settings = await db.settings.toArray();
  if (settings.length > 0) {
    const current = settings[0];
    const normalized = normalizeSettings({ ...current, ...updates });
    await db.settings.put({ ...normalized, id: (current as Settings & { id: number }).id } as Settings & { id: number });
  } else {
    await db.settings.add(normalizeSettings(updates));
  }
}

// Filter operations
export async function getFilters(): Promise<FeedFilter[]> {
  return db.filters.toArray();
}

export async function getEnabledFiltersByFeedId(feedId: string): Promise<FeedFilter[]> {
  const all = await db.filters.toArray();
  return all.filter(f => f.enabled && (f.feedId === undefined || f.feedId === feedId));
}

export async function addFilter(filter: Omit<FeedFilter, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> {
  const id = crypto.randomUUID();
  const now = Date.now();
  await db.filters.add({ ...filter, id, createdAt: now, updatedAt: now });
  return id;
}

export async function updateFilter(id: string, updates: Partial<FeedFilter>): Promise<void> {
  await db.filters.update(id, { ...updates, updatedAt: Date.now() });
}

export async function deleteFilter(id: string): Promise<void> {
  await db.filters.delete(id);
}

// Digest operations
export async function addDigest(digest: Omit<Digest, 'id' | 'createdAt'>): Promise<string> {
  const id = crypto.randomUUID();
  await db.transaction('rw', db.digests, async () => {
    const existingIds = await db.digests.where('date').equals(digest.date).primaryKeys();
    if (existingIds.length > 0) {
      await db.digests.bulkDelete(existingIds);
    }
    await db.digests.add({
      ...digest,
      id,
      createdAt: Date.now(),
    });
  });
  return id;
}

export async function getDigestByDate(date: string): Promise<Digest | undefined> {
  const matches = await db.digests.where('date').equals(date).sortBy('generatedAt');
  return matches[matches.length - 1];
}

export async function getRecentDigests(limit = 14): Promise<Digest[]> {
  const all = await db.digests.orderBy('generatedAt').reverse().toArray();
  const byDate = new Map<string, Digest>();
  for (const digest of all) {
    if (!byDate.has(digest.date)) {
      byDate.set(digest.date, digest);
    }
  }
  return Array.from(byDate.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, limit);
}
