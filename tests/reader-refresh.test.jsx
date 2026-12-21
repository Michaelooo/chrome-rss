// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { Toolbar } from '../src/components/layout/Toolbar';
import { ArticleList } from '../src/components/layout/ArticleList';
import { db } from '../src/lib/storage/db';
import { useAppStore } from '../src/store';

vi.mock('react-i18next', () => ({useTranslation: () => ({ t: key => key })}));
vi.mock('react-virtuoso', () => ({
  Virtuoso: ({ data, itemContent }) => data.map((article, i) =>
    <React.Fragment key={article.id}>{itemContent(i, article)}</React.Fragment>),
}));

it('keeps the current feed selected when a toolbar refresh updates multiple feeds', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const listeners = new Set();
  const sendMessage = vi.fn();
  vi.stubGlobal('chrome', { runtime: { sendMessage, onMessage: {
    addListener: listener => listeners.add(listener), removeListener: listener => listeners.delete(listener),
  } } });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    useAppStore.getState().setUIState({filterBy: 'all', selectedFeedId: undefined});
    await act(async () => root.render(<><Toolbar/><ArticleList/></>));
    await fc.assert(fc.asyncProperty(fc.integer({min: 1, max: 1000}), async seed => {
      await db.articles.clear();
      const feedId = 'selected-' + seed;
      await act(async () => useAppStore.getState().setUIState({selectedFeedId: feedId}));
      await vi.waitFor(() => expect(host.textContent).not.toContain('visible-'));
      const stamp = Date.now();
      const article = { isRead: true, isStarred: false, pubDate: stamp, createdAt: stamp, link: 'https://example.test/' };
      await db.articles.bulkAdd([
        {...article, id: 'inside', title: 'visible-' + seed, feedId},
        {...article, id: 'outside', title: 'outside-feed', feedId: 'other'},
      ]);
      sendMessage.mockClear();
      await act(async () => host.querySelector('[aria-label="toolbar.refresh"]').click());
      expect(sendMessage.mock.calls[0][0]).toEqual({type: 'UPDATE_ALL_FEEDS', force: true});
      await act(async () => {
        for (const listener of listeners) listener({type: 'FEEDS_UPDATED'});
        sendMessage.mock.calls[0][1]();
      });
      await vi.waitFor(() => expect(host.textContent).toContain('visible-' + seed));
      expect(host.textContent).not.toContain('outside-feed');
      // Another reader changes the DB after this list was rendered.
      await db.articles.update('inside', {isRead: false});
      const markAll = [...host.querySelectorAll('button')].find(button => button.textContent === 'articleList.markAllRead');
      await act(async () => markAll.click());
      await vi.waitFor(async () => expect((await db.articles.get('inside')).isRead).toBe(true));
      await act(async () => {
        await db.articles.clear();
        for (const listener of listeners) listener({type: 'FEEDS_UPDATED'});
      });
      await vi.waitFor(() => expect(host.textContent).not.toContain('visible-'));
    }), {numRuns: 8});
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    await db.delete();
  }
});
