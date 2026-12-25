import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import fc from 'fast-check';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  bulkUpdateArticlesReadStatus, db, getFeedsByFolder, getRecentUnreadArticles, moveFeedToFolder,
} from '../src/lib/storage/db';
import { FeedFetcher } from '../src/lib/fetcher/feed-fetcher';

const feed = {
  id: 'feed', title: 'News', url: 'https://news.example/rss',
  unreadCount: 0, lastFetchTime: 1, updateInterval: 30, lastFetchStatus: 'success',
  createdAt: 1, updatedAt: 1,
};
const article = (i, isRead = false) => ({
  id: String(i), guid: String(i), feedId: feed.id, title: 'Story ' + i, link: feed.url + '/' + i,
  pubDate: i, isRead, isStarred: false, createdAt: i,
});
const item = i => ({ guid: String(i), title: ['read', 'discard', 'keep'][i % 3], link: feed.url + '/' + i });
const payload = ids => ({ title: 'News', items: ids.map(item) });
const sample = { numRuns: 25 };

async function clearFeedData() {
  await Promise.all([db.articles.clear(), db.feeds.clear(), db.filters.clear()]);
}
afterAll(() => db.delete());

it('returns the newest N unread articles even after a long run of read articles', async () => {
  await fc.assert(fc.asyncProperty(
    fc.array(fc.boolean(), { maxLength: 50 }), fc.integer({ min: 0, max: 12 }),
    fc.integer({ min: 0, max: 65 }),
    async (flags, limit, recentRead) => {
      await db.articles.clear();
      const rows = [...flags, ...Array(recentRead).fill(true)].map((read, i) => article(i, read));
      await db.articles.bulkAdd(rows);
      const expected = rows.filter(row => !row.isRead).reverse().slice(0, limit);
      expect(await getRecentUnreadArticles(limit)).toEqual(expected);
    }
  ), { ...sample, examples: [[[false], 1, 50], [[false], 0, 1]] });
});

it('moves feeds back to root alongside legacy records with missing or null folderId', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom(null, undefined, 'folder'), { maxLength: 20 }), async folders => {
    await db.feeds.clear();
    const rows = folders.map((folderId, i) => {
      const row = { ...feed, id: String(i) };
      if (folderId !== undefined) row.folderId = folderId;
      return row;
    });
    await db.feeds.bulkAdd([...rows, { ...feed, folderId: 'folder' }]);
    await moveFeedToFolder(feed.id);
    const rootIds = (await getFeedsByFolder()).map(row => row.id);
    expect(rootIds.sort()).toEqual([...rows.filter(row => row.folderId == null).map(row => row.id), feed.id].sort());
    const ordered = (await getFeedsByFolder()).map(row => row.sortOrder).sort((a, b) => a - b);
    expect(ordered).toEqual(Array.from({ length: rootIds.length }, (_, i) => i + 1));
  }), sample);
});

it('counts each stable GUID once across subscription, repeated items and overlapping refreshes', async () => {
  const ids = fc.array(fc.integer({ min: 0, max: 12 }), { maxLength: 18 });
  await fc.assert(fc.asyncProperty(ids, ids, async (first, next) => {
    await clearFeedData();
    const fetcher = new FeedFetcher();
    vi.spyOn(fetcher, 'fetchFeed').mockResolvedValueOnce(payload(first)).mockResolvedValue(payload(next));
    vi.spyOn(fetcher, 'getFeedFavicon').mockResolvedValue(undefined);
    const feedId = await fetcher.subscribe(feed.url);
    const subscription = await db.feeds.get(feedId);
    const initial = new Set(first);
    expect(subscription.unreadCount).toBe(initial.size);
    for (const [title, action] of [['read', 'mark-read'], ['discard', 'delete']]) {
      await db.filters.add({
        id: title, feedId, enabled: true, conditionOperator: 'AND',
        conditions: [{ field: 'title', operator: 'equals', value: title }], actions: [{ type: action }],
      });
    }
    const runs = await Promise.all([fetcher.updateFeedArticles(subscription), fetcher.updateFeedArticles(subscription)]);
    const added = [...new Set(next)].filter(id => !initial.has(id) && id % 3 !== 1);
    expect(runs.every(result => result.success)).toBe(true);
    expect(runs.reduce((sum, result) => sum + result.newArticlesCount, 0)).toBe(added.length);
    const rows = await db.articles.toArray();
    const expected = [...initial, ...added].map(String).sort();
    expect(rows.map(row => row.guid).sort()).toEqual(expected);
    expect((await db.feeds.get(feedId)).unreadCount).toBe(initial.size + added.filter(id => id % 3 === 2).length);
    expect(rows.filter(row => !row.isRead)).toHaveLength((await db.feeds.get(feedId)).unreadCount);
  }), { ...sample, examples: [[[1, 1], [1, 3, 3, 4, 5, 5]]] });
});

it.each([true, false])('discards responses after changing the feed URL (request succeeds: %s)', async succeeds => {
  await clearFeedData();
  await db.feeds.add(feed);
  const response = Promise.withResolvers();
  const fetcher = new FeedFetcher();
  vi.spyOn(fetcher, 'fetchFeed').mockReturnValue(response.promise);
  const refresh = fetcher.updateFeedArticles(feed);
  await db.feeds.update(feed.id, { url: 'https://replaced.example/rss' });
  const edited = await db.feeds.get(feed.id);
  if (succeeds) response.resolve(payload([1]));
  else response.reject(new Error('old URL unavailable'));
  await refresh;
  expect(await db.feeds.get(feed.id)).toEqual(edited);
  expect(await db.articles.count()).toBe(0);
});

it('rolls back a new subscription if an article write fails and accepts a retry', async () => {
  await clearFeedData();
  const fetcher = new FeedFetcher();
  vi.spyOn(fetcher, 'fetchFeed').mockResolvedValue(payload([1, 2]));
  vi.spyOn(fetcher, 'getFeedFavicon').mockResolvedValue(undefined);
  const failSecond = (_id, row) => { if (row.guid === '2') throw new Error('injected write failure'); };
  db.articles.hook('creating', failSecond);
  try {
    await expect(fetcher.subscribe(feed.url)).rejects.toThrow('injected write failure');
    expect(await db.feeds.count()).toBe(0);
    expect(await db.articles.count()).toBe(0);
  } finally {
    db.articles.hook('creating').unsubscribe(failSecond);
  }
  await fetcher.subscribe(feed.url);
  expect(await db.feeds.count()).toBe(1);
  expect(await db.articles.count()).toBe(2);
});

it('applies read operations to current persisted rows when clients retain stale snapshots', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }), async flags => {
    await clearFeedData();
    const snapshots = flags.map((isRead, i) => article(i, isRead));
    await db.feeds.add({ ...feed, unreadCount: flags.filter(isRead => !isRead).length });
    await db.articles.bulkAdd(snapshots);
    await bulkUpdateArticlesReadStatus(snapshots, true);
    // A second client retained the old snapshot, including the original unread flags.
    await bulkUpdateArticlesReadStatus(snapshots, false);
    expect((await db.articles.toArray()).every(row => row.isRead === false)).toBe(true);
    await Promise.all(snapshots.map(row => bulkUpdateArticlesReadStatus([row], true)));
    expect((await db.articles.toArray()).every(row => row.isRead === true)).toBe(true);
    expect((await db.feeds.get(feed.id)).unreadCount).toBe(0);
  }), { ...sample, examples: [[[false, true]]] });
});

// Schemas from the released database versions. Changes in the current constructor
// must not alter the historical fixture against which the migration is checked.
function schemaAt(version) {
  const schema = {
    feeds: 'id, url, folderId, lastFetchTime, unreadCount',
    articles: 'id, feedId, pubDate, isRead, isStarred, [feedId+isRead], [feedId+pubDate]',
    folders: 'id, parentId, order', filters: 'id, feedId, enabled', settings: '++id',
  };
  if (version >= 2) schema.articles += ', [isStarred+starredAt]';
  if (version >= 4) schema.digests = 'id, date, generatedAt';
  if (version >= 8) Object.assign(schema, {
    articleDocuments: 'articleId, contentHash, updatedAt',
    articleArtifacts: 'id, articleId, kind, status, updatedAt, [articleId+kind]',
    processingJobs: 'id, articleId, type, status, updatedAt, [status+updatedAt]',
  });
  if (version >= 10) schema.articles += ', starredAt, [feedId+guid]';
  return schema;
}

describe('historical database upgrades', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])('preserves user data and indexes starting at v%i', async version => {
    await db.delete();
    const legacy = new Dexie(db.name);
    legacy.version(version).stores(schemaAt(version));
    const settings = { id: 7, theme: 'dark', maxArticlesPerFeed: 93 };
    try {
      await legacy.open();
      await legacy.table('settings').add(settings);
      await legacy.table('articles').add(article(2));
      await legacy.table('feeds').add(feed);
    } finally {
      legacy.close();
    }
    await db.open();
    expect(await db.settings.get(7)).toMatchObject(settings);
    expect(await db.feeds.get(feed.id)).toEqual(feed);
    expect(await db.articles.where('[feedId+pubDate]').equals([feed.id, 2]).first()).toEqual(article(2));
    const expected = schemaAt(10);
    expect(db.tables.map(table => table.name).sort()).toEqual(Object.keys(expected).sort());
    for (const table of db.tables) {
      const [key, ...indexes] = expected[table.name].split(', ');
      expect(table.schema.primKey.src).toBe(key);
      expect(table.schema.indexes.map(index => index.src).sort()).toEqual(indexes.sort());
    }
  });
});

it('keeps feed counts and the toolbar badge consistent after overlapping reads and refreshes', async () => {
  const { markArticleAsRead } = await import('../src/lib/storage/db');
  const { updateUnreadBadge } = await import('../src/lib/chrome/badge');
  const setBadgeText = vi.fn();
  vi.stubGlobal('chrome', {action: {setBadgeText, setBadgeBackgroundColor: vi.fn()}});
  try {
    const counts = fc.array(fc.nat(12000), {maxLength: 5});
    await fc.assert(fc.asyncProperty(counts, async others => {
      await clearFeedData();
      const fetcher = new FeedFetcher();
      vi.spyOn(fetcher, 'fetchFeed').mockResolvedValue(payload([0, 1]));
      await db.feeds.add({...feed, unreadCount: 1});
      await db.articles.add(article(0));
      await Promise.all([fetcher.updateFeedArticles(feed), markArticleAsRead('0'), markArticleAsRead('0')]);
      expect((await db.feeds.get(feed.id)).unreadCount).toBe(1);
      await db.feeds.bulkAdd(others.map((count, i) => ({...feed, id: 'other-' + i, unreadCount: count})));
      await updateUnreadBadge();
      const sum = 1 + others.reduce((acc, n) => acc + n, 0);
      expect(setBadgeText).toHaveBeenLastCalledWith({text: sum > 9999 ? '9999+' : String(sum)});
      await db.feeds.clear();
      await updateUnreadBadge();
      expect(setBadgeText).toHaveBeenLastCalledWith({text: ''});
    }), {...sample, examples: [[[]], [[9998]], [[9999]]]});
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps explicit names after refresh but prefers RSS titles to discovery hints', async () => {
  await clearFeedData();
  const fetcher = new FeedFetcher();
  const fetch = vi.spyOn(fetcher, 'fetchFeed').mockResolvedValue(payload([]));
  vi.spyOn(fetcher, 'getFeedFavicon').mockResolvedValue(undefined);
  const named = await fetcher.subscribe(feed.url, undefined, { customTitle: 'Personal' });
  const discovered = await fetcher.subscribe(feed.url + '/2', undefined, { title: 'Page title' });
  expect((await db.feeds.get(discovered)).title).toBe('News');
  fetch.mockResolvedValue({ ...payload([2]), title: 'Updated' });
  for (const id of [named, discovered]) {
    const result = await fetcher.updateFeedArticles(await db.feeds.get(id));
    expect(result.success).toBe(true);
  }
  expect((await db.feeds.get(named)).title).toBe('Personal');
  expect((await db.feeds.get(discovered)).title).toBe('Updated');
});
