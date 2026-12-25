// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, addFeed, addArticles, getLatestArticleTimes } from './db';

beforeEach(async () => {
  await db.feeds.clear();
  await db.articles.clear();
});

const makeFeed = (url: string) =>
  addFeed({
    url,
    title: url,
    updateInterval: 0,
    lastFetchTime: 0,
    lastFetchStatus: 'success',
    unreadCount: 0,
  });

const makeArticle = (feedId: string, pubDate: number, guid: string) => ({
  feedId,
  title: `article-${guid}`,
  link: `https://example.test/${guid}`,
  pubDate,
  guid,
  isRead: false,
  isStarred: false,
});

describe('getLatestArticleTimes', () => {
  it('每个订阅源只返回最新一篇文章的时间', async () => {
    const feedA = await makeFeed('https://a.test/rss');
    const feedB = await makeFeed('https://b.test/rss');

    await addArticles([
      makeArticle(feedA, 1_000, 'a1'),
      makeArticle(feedA, 5_000, 'a2'),
      makeArticle(feedA, 3_000, 'a3'),
      makeArticle(feedB, 2_000, 'b1'),
    ]);

    const times = await getLatestArticleTimes();

    expect(times.get(feedA)).toBe(5_000);
    expect(times.get(feedB)).toBe(2_000);
  });

  it('没有文章的订阅源不出现在结果里', async () => {
    const empty = await makeFeed('https://empty.test/rss');
    const filled = await makeFeed('https://filled.test/rss');
    await addArticles([makeArticle(filled, 9_000, 'f1')]);

    const times = await getLatestArticleTimes();

    expect(times.has(empty)).toBe(false);
    expect(times.get(filled)).toBe(9_000);
  });

  it('完全没有订阅源时返回空 Map', async () => {
    const times = await getLatestArticleTimes();
    expect(times.size).toBe(0);
  });

  it('两个订阅源文章时间交错时互不干扰', async () => {
    const feedA = await makeFeed('https://x.test/rss');
    const feedB = await makeFeed('https://y.test/rss');

    // 交错插入，确认按 feedId 分组取最大值而不是取全局最后一条
    await addArticles([
      makeArticle(feedA, 1_000, 'x1'),
      makeArticle(feedB, 8_000, 'y1'),
      makeArticle(feedA, 4_000, 'x2'),
      makeArticle(feedB, 2_000, 'y2'),
    ]);

    const times = await getLatestArticleTimes();

    expect(times.get(feedA)).toBe(4_000);
    expect(times.get(feedB)).toBe(8_000);
  });
});
