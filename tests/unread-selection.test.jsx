// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ArticleList } from '../src/components/layout/ArticleList';
import { db } from '../src/lib/storage/db';
import { useAppStore } from '../src/store';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: key => key }) }));
vi.mock('react-virtuoso', () => ({
  Virtuoso: ({ data, itemContent }) =>
    data.map((article, i) => <React.Fragment key={article.id}>{itemContent(i, article)}</React.Fragment>),
}));

it('keeps the reader selection when clicking an unread article removes it from the unread list', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: vi.fn(), onMessage: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await db.articles.clear();
    await db.feeds.clear();
    const now = Date.now();
    const feed = {
      id: 'f1',
      url: 'https://example.test/rss',
      title: 'Feed 1',
      updateInterval: 30,
      lastFetchTime: now,
      lastFetchStatus: 'success',
      unreadCount: 1,
      createdAt: now,
      updatedAt: now,
    };
    await db.feeds.add(feed);
    await db.articles.add({
      id: 'a1',
      feedId: 'f1',
      title: 'Unread article',
      link: 'https://example.test/a1',
      pubDate: now,
      guid: 'a1',
      isRead: false,
      isStarred: false,
      createdAt: now,
    });
    useAppStore.getState().replaceFeeds([feed]);
    useAppStore.getState().setUIState({
      selectedFeedId: 'f1',
      selectedFolderId: undefined,
      selectedArticleId: undefined,
      filterBy: 'unread',
    });

    await act(async () => root.render(<ArticleList />));
    await vi.waitFor(() => expect(host.textContent).toContain('Unread article'));

    const title = host.querySelector('h3');
    await act(async () => title.click());

    await vi.waitFor(async () => expect((await db.articles.get('a1')).isRead).toBe(true));
    // 文章已从「未读」列表移除，但阅读器选择必须保留
    expect(useAppStore.getState().uiState.selectedArticleId).toBe('a1');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    await db.delete();
  }
});
