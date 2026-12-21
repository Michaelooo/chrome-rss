// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// 批量添加依赖网络抓取，这里把 subscribe 换成可控的假实现
const subscribeMock = vi.fn();
vi.mock('@/lib/fetcher/feed-fetcher', () => ({
  feedFetcher: {
    subscribe: (...args: unknown[]) => subscribeMock(...args),
  },
}));

const { addFeedsInBatch } = await import('./batch-add-feeds');
const { db, addFeed } = await import('@/lib/storage/db');

beforeEach(async () => {
  subscribeMock.mockReset();
  await db.feeds.clear();
});

describe('addFeedsInBatch', () => {
  it('全部成功时三个桶分别归类', async () => {
    subscribeMock.mockResolvedValue('feed-id');

    const result = await addFeedsInBatch([
      { name: 'A', url: 'https://a.test/rss' },
      { url: 'https://b.test/rss' },
    ]);

    expect(result.added).toHaveLength(2);
    expect(result.skipped).toHaveLength(0);
    expect(result.failed).toHaveLength(0);
    expect(result.added[0].title).toBe('A');
    // 没填名称时回退成 URL
    expect(result.added[1].title).toBe('https://b.test/rss');
  });

  it('单条失败不影响其他条', async () => {
    subscribeMock
      .mockResolvedValueOnce('ok')
      .mockRejectedValueOnce(new Error('boom'));

    const result = await addFeedsInBatch([
      { url: 'https://ok.test/rss' },
      { url: 'https://bad.test/rss' },
    ]);

    expect(result.added.map(item => item.url)).toEqual(['https://ok.test/rss']);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].error).toBe('boom');
  });

  it('地址已存在时归入 skipped，不重复抓取', async () => {
    await addFeed({
      url: 'https://dup.test/rss',
      title: '已有',
      updateInterval: 0,
      lastFetchTime: 0,
      lastFetchStatus: 'success',
      unreadCount: 0,
    });

    const result = await addFeedsInBatch([{ name: '新名字', url: 'https://dup.test/rss' }]);

    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].title).toBe('新名字');
    expect(subscribeMock).not.toHaveBeenCalled();
  });

  it('同一次提交里重复填写的地址只处理一次', async () => {
    subscribeMock.mockResolvedValue('feed-id');

    const result = await addFeedsInBatch([
      { url: 'https://same.test/rss' },
      { url: 'https://same.test/rss' },
    ]);

    expect(result.added).toHaveLength(1);
    expect(result.skipped).toHaveLength(1);
    expect(subscribeMock).toHaveBeenCalledTimes(1);
  });

  it('空地址直接忽略', async () => {
    const result = await addFeedsInBatch([{ url: '   ' }, { url: '' }]);

    expect(result.added).toHaveLength(0);
    expect(result.skipped).toHaveLength(0);
    expect(result.failed).toHaveLength(0);
    expect(subscribeMock).not.toHaveBeenCalled();
  });

  it('共享设置会透传给每一个订阅源', async () => {
    subscribeMock.mockResolvedValue('feed-id');

    await addFeedsInBatch(
      [{ url: 'https://x.test/rss' }, { url: 'https://y.test/rss' }],
      { folderId: 'folder-1', fullContentFetch: true, updateInterval: 30 }
    );

    expect(subscribeMock).toHaveBeenCalledTimes(2);
    for (const [, folderId, options] of subscribeMock.mock.calls) {
      expect(folderId).toBe('folder-1');
      expect(options).toMatchObject({ fullContentFetch: true, updateInterval: 30 });
    }
  });
});

it('与网页发现共用去重规则，保留路径和查询参数的大小写', async () => {
  await addFeed({
    url: 'https://example.test/Rss/', title: 'A', updateInterval: 0, lastFetchTime: 0,
    lastFetchStatus: 'success', unreadCount: 0,
  });
  const result = await addFeedsInBatch([
    { url: 'https://EXAMPLE.test/Rss#latest' },
    { url: 'https://example.test/rss', name: 'B' },
    { url: 'https://example.test/rss/' },
    { url: 'https://example.test/rss?q=X' },
    { url: 'https://example.test/rss?q=x' },
  ]);
  expect(result.skipped).toHaveLength(2);
  expect(result.added.map(f => f.title)).toEqual([
    'B', 'https://example.test/rss?q=X', 'https://example.test/rss?q=x',
  ]);
  expect(subscribeMock.mock.calls[0][2].customTitle).toBe('B');
});
