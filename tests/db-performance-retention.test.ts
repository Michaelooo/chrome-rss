// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addArticles,
  addFeed,
  db,
  deleteOldArticles,
  enforceRetentionPolicy,
  getStarredCount,
  getStorageSummary,
  getTodayCount,
  markScopeArticlesReadStatus,
  queryArticles,
  restoreArticlesReadStatus,
  updateSettings,
} from '../src/lib/storage/db';
import { applyFilters } from '../src/lib/filter/engine';
import type { FeedFilter } from '../src/types';

const DAY_MS = 24 * 60 * 60 * 1000;

async function resetAll() {
  await Promise.all([
    db.feeds.clear(),
    db.articles.clear(),
    db.folders.clear(),
    db.filters.clear(),
    db.articleDocuments.clear(),
    db.articleArtifacts.clear(),
    db.processingJobs.clear(),
    db.settings.clear(),
  ]);
}

beforeEach(resetAll);
afterAll(() => db.delete());

describe('DB v10 indexed pagination, scope read/undo, and retention', () => {
  it('paginates, filters (unread/starred/today), sorts, and searches articles accurately', async () => {
    const now = Date.now();
    const feedA = await addFeed({
      url: 'https://a.example/rss',
      title: 'Alpha Feed',
      updateInterval: 30,
      lastFetchTime: now,
      lastFetchStatus: 'success',
      unreadCount: 3,
    });
    const feedB = await addFeed({
      url: 'https://b.example/rss',
      title: 'Beta Feed',
      updateInterval: 30,
      lastFetchTime: now,
      lastFetchStatus: 'success',
      unreadCount: 1,
    });

    await addArticles([
      { feedId: feedA, title: 'Zebra Post', link: 'https://a.example/1', pubDate: now - 3 * DAY_MS, guid: 'g1', isRead: true, isStarred: true, starredAt: now - 1000 },
      { feedId: feedA, title: 'Alpha Post', link: 'https://a.example/2', pubDate: now - 1000, guid: 'g2', isRead: false, isStarred: false, description: '<p>Rust performance guide</p>' },
      { feedId: feedA, title: 'Middle Post', link: 'https://a.example/3', pubDate: now - 2000, guid: 'g3', isRead: false, isStarred: true, starredAt: now - 500 },
      { feedId: feedB, title: 'Beta Story', link: 'https://b.example/1', pubDate: now - 500, guid: 'g4', isRead: false, isStarred: false },
    ]);

    const page1 = await queryArticles({ filterBy: 'all', sortBy: 'date-desc' }, { offset: 0, limit: 2 });
    expect(page1.items.map(a => a.title)).toEqual(['Beta Story', 'Alpha Post']);
    expect(page1.hasMore).toBe(true);

    const page2 = await queryArticles({ filterBy: 'all', sortBy: 'date-desc' }, { offset: 2, limit: 2 });
    expect(page2.items.map(a => a.title)).toEqual(['Middle Post', 'Zebra Post']);
    expect(page2.hasMore).toBe(false);

    const starred = await queryArticles({ filterBy: 'starred' }, { limit: 10 });
    expect(starred.items.map(a => a.title)).toEqual(['Middle Post', 'Zebra Post']);
    expect(await getStarredCount()).toBe(2);
    expect(await getTodayCount()).toBe(3);

    const byTitle = await queryArticles({ filterBy: 'all', sortBy: 'title' }, { limit: 10 });
    expect(byTitle.items.map(a => a.title)).toEqual(['Alpha Post', 'Beta Story', 'Middle Post', 'Zebra Post']);

    const search = await queryArticles({ filterBy: 'all', searchQuery: 'rust performance' }, { limit: 10 });
    expect(search.items.map(a => a.title)).toEqual(['Alpha Post']);

    const summary = await getStorageSummary();
    expect(summary.totalArticles).toBe(4);
    expect(summary.starredArticles).toBe(2);
    expect(summary.oldestPubDate).toBe(now - 3 * DAY_MS);
    expect(summary.newestPubDate).toBe(now - 500);
  });

  it('marks entire DB scope read beyond pagination and precisely undoes only changed IDs', async () => {
    const now = Date.now();
    const feedId = await addFeed({
      url: 'https://scope.example/rss',
      title: 'Scope Feed',
      updateInterval: 30,
      lastFetchTime: now,
      lastFetchStatus: 'success',
      unreadCount: 2,
    });

    await addArticles([
      { feedId, title: 'Already Read', link: 'https://scope.example/1', pubDate: now - 3000, guid: '1', isRead: true, isStarred: false },
      { feedId, title: 'Unread 1', link: 'https://scope.example/2', pubDate: now - 2000, guid: '2', isRead: false, isStarred: false },
      { feedId, title: 'Unread 2', link: 'https://scope.example/3', pubDate: now - 1000, guid: '3', isRead: false, isStarred: false },
    ]);

    const { changedIds, feedUnreadCounts } = await markScopeArticlesReadStatus(
      { feedId, filterBy: 'all' },
      true
    );
    expect(changedIds).toHaveLength(2);
    expect(feedUnreadCounts.get(feedId)).toBe(0);
    expect((await db.feeds.get(feedId))?.unreadCount).toBe(0);

    // Undo restores ONLY the 2 articles that transitioned, leaving "Already Read" read
    const afterUndo = await restoreArticlesReadStatus(changedIds, false);
    expect(afterUndo.get(feedId)).toBe(2);
    const all = await db.articles.where('feedId').equals(feedId).toArray();
    const alreadyRead = all.find(a => a.title === 'Already Read');
    expect(alreadyRead?.isRead).toBe(true);
    expect(all.filter(a => !a.isRead)).toHaveLength(2);
  });

  it('cascades deletes to documents/artifacts/jobs and recalculates unreadCount in deleteOldArticles', async () => {
    const now = Date.now();
    const feedId = await addFeed({
      url: 'https://old.example/rss',
      title: 'Old Feed',
      updateInterval: 30,
      lastFetchTime: now,
      lastFetchStatus: 'success',
      unreadCount: 3,
    });

    await db.articles.bulkAdd([
      { id: 'old-unread', feedId, title: 'Old Unread', link: 'https://old.example/1', pubDate: now - 40 * DAY_MS, guid: '1', isRead: false, isStarred: false, createdAt: now },
      { id: 'old-starred', feedId, title: 'Old Starred', link: 'https://old.example/2', pubDate: now - 40 * DAY_MS, guid: '2', isRead: false, isStarred: true, starredAt: now - 10, createdAt: now },
      { id: 'fresh-unread', feedId, title: 'Fresh', link: 'https://old.example/3', pubDate: now - 2 * DAY_MS, guid: '3', isRead: false, isStarred: false, createdAt: now },
    ]);
    await db.articleDocuments.put({
      articleId: 'old-unread',
      source: 'content',
      canonicalHtml: '<p>old</p>',
      blocks: [],
      contentHash: 'h1',
      pipelineVersion: 1,
      textLength: 3,
      completeness: { level: 'low', reasons: [], imageCount: 0, restoredImageCount: 0 },
      createdAt: now,
      updatedAt: now,
    });
    await db.articleArtifacts.put({
      id: 'old-unread|title-translation',
      articleId: 'old-unread',
      kind: 'title-translation',
      provider: 'ai',
      model: 'm',
      promptVersion: 1,
      status: 'completed',
      updatedAt: now,
    });
    await db.processingJobs.put({
      id: 'old-unread|translate-body',
      articleId: 'old-unread',
      type: 'translate-body',
      artifactId: 'old-unread|body-translation',
      status: 'completed',
      nextChunkIndex: 1,
      totalChunks: 1,
      retryCount: 0,
      createdAt: now,
      updatedAt: now,
    });

    const deleted = await deleteOldArticles(30);
    expect(deleted).toBe(1);
    expect(await db.articles.get('old-unread')).toBeUndefined();
    expect(await db.articles.get('old-starred')).toBeDefined();
    expect(await db.articleDocuments.get('old-unread')).toBeUndefined();
    expect(await db.articleArtifacts.get('old-unread|title-translation')).toBeUndefined();
    expect(await db.processingJobs.get('old-unread|translate-body')).toBeUndefined();
    expect((await db.feeds.get(feedId))?.unreadCount).toBe(2);
  });

  it('enforceRetentionPolicy only deletes read & unstarred articles by age and per-feed cap', async () => {
    const now = Date.now();
    await updateSettings({ articleRetentionDays: 30, maxArticlesPerFeed: 2 });
    const feedId = await addFeed({
      url: 'https://ret.example/rss',
      title: 'Retention Feed',
      updateInterval: 30,
      lastFetchTime: now,
      lastFetchStatus: 'success',
      unreadCount: 2,
    });

    await db.articles.bulkAdd([
      { id: 'old-read', feedId, title: 'Old Read', link: 'https://ret.example/1', pubDate: now - 45 * DAY_MS, guid: '1', isRead: true, isStarred: false, createdAt: now },
      { id: 'old-unread', feedId, title: 'Old Unread', link: 'https://ret.example/2', pubDate: now - 45 * DAY_MS, guid: '2', isRead: false, isStarred: false, createdAt: now },
      { id: 'cap-read', feedId, title: 'Cap Read', link: 'https://ret.example/3', pubDate: now - 5 * DAY_MS, guid: '3', isRead: true, isStarred: false, createdAt: now },
      { id: 'newest-1', feedId, title: 'Newest 1', link: 'https://ret.example/4', pubDate: now - 2 * DAY_MS, guid: '4', isRead: true, isStarred: false, createdAt: now },
      { id: 'newest-2', feedId, title: 'Newest 2', link: 'https://ret.example/5', pubDate: now - 1 * DAY_MS, guid: '5', isRead: false, isStarred: false, createdAt: now },
    ]);

    const deleted = await enforceRetentionPolicy();
    expect(deleted).toBe(2); // old-read (age) + cap-read (per-feed cap)
    expect(await db.articles.get('old-read')).toBeUndefined();
    expect(await db.articles.get('cap-read')).toBeUndefined();
    expect(await db.articles.get('old-unread')).toBeDefined(); // unread preserved!
    expect(await db.articles.get('newest-1')).toBeDefined();
    expect(await db.articles.get('newest-2')).toBeDefined();
  });

  it('persists tags from filter add-tag action', () => {
    const filter: FeedFilter = {
      id: 'f1',
      name: 'AI Tag',
      enabled: true,
      conditionOperator: 'AND',
      conditions: [{ id: 'c1', field: 'title', operator: 'contains', value: 'LLM', isRegex: false }],
      actions: [
        { type: 'add-tag', value: 'AI' },
        { type: 'add-tag', value: 'AI' },
        { type: 'add-tag', value: '精选' },
      ],
      createdAt: 1,
      updatedAt: 1,
    };

    const output = applyFilters(
      [{ title: 'New LLM benchmark', link: 'https://x.test', description: undefined, content: undefined, author: undefined, tags: [] as string[] }],
      [filter]
    );
    expect(output[0].tags).toEqual(['AI', '精选']);
  });
});
