// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, updateSettings } from '../src/lib/storage/db';
import { useAppStore } from '../src/store';
import { ArticleList } from '../src/components/layout/ArticleList';
import { ArticleReader } from '../src/components/layout/ArticleReader';
import { ContextMenu } from '../src/components/ui/ContextMenu';
import { dispatchAppCommand, isEditableTarget } from '../src/lib/keyboard';
import { useTheme } from '../src/lib/use-theme';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: key => key }) }));
vi.mock('react-virtuoso', () => ({
  Virtuoso: React.forwardRef(({ data, itemContent }, _ref) =>
    data.map((article, i) => <React.Fragment key={article.id}>{itemContent(i, article)}</React.Fragment>)
  ),
}));

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage: vi.fn(),
      getURL: path => `chrome-extension://test/${path}`,
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
  });
  await Promise.all([
    db.feeds.clear(),
    db.articles.clear(),
    db.articleDocuments.clear(),
    db.articleArtifacts.clear(),
    db.settings.clear(),
  ]);
});

afterAll(async () => {
  await db.delete();
  vi.unstubAllGlobals();
});

describe('UI overhaul regressions and interactive features', () => {
  it('keeps the ArticleList filter bar visible when empty and lets user switch back to all', async () => {
    const now = Date.now();
    await db.articles.add({
      id: 'read-only-1',
      feedId: 'feed-1',
      title: 'Archived Story',
      link: 'https://example.test/1',
      pubDate: now,
      guid: 'g1',
      isRead: true,
      isStarred: false,
      createdAt: now,
    });

    useAppStore.getState().setUIState({
      filterBy: 'unread',
      selectedFeedId: undefined,
      selectedFolderId: undefined,
      searchQuery: '',
      viewMode: 'list',
      sortBy: 'date-desc',
    });

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<ArticleList />));
      await vi.waitFor(() => expect(host.textContent).toContain('articleList.allCaughtUp'));
      // Filter bar is still mounted even when list is empty!
      const allButton = [...host.querySelectorAll('button')].find(
        btn => btn.textContent === 'articleList.filterAll'
      );
      expect(allButton).toBeTruthy();

      await act(async () => allButton.click());
      await vi.waitFor(() => expect(host.textContent).toContain('Archived Story'));

      // Keyboard j selects the first article
      await act(async () => dispatchAppCommand('next-article'));
      expect(useAppStore.getState().uiState.selectedArticleId).toBe('read-only-1');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('re-applies code copy and image lightbox enhancements after switching ArticleReader to translated mode', async () => {
    const now = Date.now();
    await db.articles.add({
      id: 'art-trans',
      feedId: 'feed-1',
      title: 'English Title',
      link: 'https://example.test/post',
      content: '<p>Hello world</p><pre><code class="language-ts">const x = 1;</code></pre><img src="https://example.test/photo.jpg" alt="Hero">',
      pubDate: now,
      guid: 'art-trans',
      isRead: false,
      isStarred: false,
      createdAt: now,
    });

    // Pre-build document & matching completed body translation artifact
    const { getOrBuildArticleDocument, hashText } = await import('../src/lib/content/article-document');
    const article = await db.articles.get('art-trans');
    const doc = await getOrBuildArticleDocument(article);
    const titleHash = await hashText(article.title.trim());

    await updateSettings({
      enableTranslation: true,
      bodyTranslationProvider: 'google',
      translationTargetLanguage: 'zh-CN',
      defaultTranslationView: 'original',
      autoFetchFullContent: false,
    });
    const loadedSettings = await import('../src/lib/storage/db').then(m => m.getSettings());
    useAppStore.setState({ settings: loadedSettings });

    await db.articleArtifacts.put({
      id: 'art-trans|body-translation',
      articleId: 'art-trans',
      kind: 'body-translation',
      contentHash: doc.contentHash,
      titleHash,
      targetLanguage: 'zh-CN',
      provider: 'google',
      model: 'google-translate',
      promptVersion: 1,
      status: 'completed',
      data: {
        originalTitle: 'English Title',
        translatedTitle: '中文标题',
        blocks: doc.blocks.map(b => ({ blockId: b.id, translatedText: `译:${b.text}` })),
        completedBlockIds: doc.blocks.map(b => b.id),
        totalBlocks: doc.blocks.length,
      },
      generatedAt: now,
      updatedAt: now,
    });

    useAppStore.getState().setUIState({ selectedArticleId: 'art-trans' });

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<ArticleReader />));
      await vi.waitFor(() => expect(host.querySelector('.article-code-copy')).toBeTruthy());

      // Switch to translated view ("译文")
      const transBtn = [...host.querySelectorAll('button')].find(b => b.textContent === '译文');
      expect(transBtn).toBeTruthy();
      await act(async () => transBtn.click());

      await vi.waitFor(() => expect(host.textContent).toContain('中文标题'));
      // DOM enhancement MUST re-run on translated HTML so code copy & lightbox stay functional
      expect(host.querySelector('.article-code-copy')).toBeTruthy();
      const img = host.querySelector('article img');
      expect(img).toBeTruthy();
      await act(async () => img.click());
      await vi.waitFor(() => expect(document.body.querySelector('[role="dialog"]')).toBeTruthy());
      const dialog = document.body.querySelector('[role="dialog"]');
      expect(dialog?.parentElement).toBe(document.body);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('applies sepia theme via data-theme="sepia" without .dark class and suppresses shortcuts in inputs', async () => {
    const input = document.createElement('input');
    const div = document.createElement('div');
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(div)).toBe(false);

    await updateSettings({ theme: 'sepia' });
    const ThemeProbe = () => {
      useTheme();
      return null;
    };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<ThemeProbe />));
      await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('sepia'));
      expect(document.documentElement.classList.contains('dark')).toBe(false);
    } finally {
      await act(async () => root.unmount());
      host.remove();
      document.documentElement.classList.remove('dark');
      delete document.documentElement.dataset.theme;
    }
  });

  it('cleans up capture scroll listeners when ContextMenu closes', async () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <ContextMenu items={[{ label: 'Action', onClick: vi.fn() }]}>
            <div data-testid="trigger">Right click me</div>
          </ContextMenu>
        )
      );
      const trigger = host.querySelector('[data-testid="trigger"]');
      await act(async () => {
        trigger.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }));
      });
      const menu = document.body.querySelector('[role="menu"]');
      expect(menu).toBeTruthy();
      expect(menu.parentElement).toBe(document.body);
      expect(host.querySelector('[role="menu"]')).toBeNull();
      expect(menu.style.left).toBe('20px');
      expect(menu.style.top).toBe('20px');

      const addedScrollCall = addSpy.mock.calls.find(call => call[0] === 'scroll');
      expect(addedScrollCall).toBeTruthy();

      // Dispatch scroll -> menu closes & exact same listener reference is removed
      await act(async () => {
        document.dispatchEvent(new Event('scroll'));
      });
      await vi.waitFor(() => expect(document.body.querySelector('[role="menu"]')).toBeNull());
      const removedScrollCall = removeSpy.mock.calls.find(
        call => call[0] === 'scroll' && call[1] === addedScrollCall[1] && call[2] === true
      );
      expect(removedScrollCall).toBeTruthy();
    } finally {
      await act(async () => root.unmount());
      host.remove();
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  it('prevents stale slow article loads from overwriting a newly selected article', async () => {
    const now = Date.now();
    await db.articles.bulkAdd([
      {
        id: 'slow-1',
        feedId: 'feed-1',
        title: 'Slow Article One',
        link: 'https://example.test/1',
        content: '<p>Old body</p>',
        pubDate: now - 1000,
        guid: 'slow-1',
        isRead: true,
        isStarred: false,
        createdAt: now,
      },
      {
        id: 'fast-2',
        feedId: 'feed-1',
        title: 'Fast Article Two',
        link: 'https://example.test/2',
        content: '<p>Fresh body</p>',
        pubDate: now,
        guid: 'fast-2',
        isRead: true,
        isStarred: false,
        createdAt: now,
      },
    ]);

    await updateSettings({ autoFetchFullContent: false });
    const loadedSettings = await import('../src/lib/storage/db').then(m => m.getSettings());
    useAppStore.setState({ settings: loadedSettings });

    const slowGate = Promise.withResolvers();
    const realGet = db.articles.get.bind(db.articles);
    const getSpy = vi.spyOn(db.articles, 'get').mockImplementation(async id => {
      const row = await realGet(id);
      if (id === 'slow-1') {
        await slowGate.promise;
      }
      return row;
    });

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      useAppStore.getState().setUIState({ selectedArticleId: 'slow-1' });
      await act(async () => root.render(<ArticleReader />));

      // Switch rapidly to fast-2 before slow-1 finishes loading
      await act(async () => useAppStore.getState().setUIState({ selectedArticleId: 'fast-2' }));
      await vi.waitFor(() => expect(host.textContent).toContain('Fast Article Two'));

      // Now let slow-1 resolve late -> MUST be discarded!
      await act(async () => {
        slowGate.resolve();
        await new Promise(r => setTimeout(r, 30));
      });
      expect(host.textContent).toContain('Fast Article Two');
      expect(host.textContent).not.toContain('Slow Article One');
    } finally {
      getSpy.mockRestore();
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('keeps selected article rendered in ArticleReader after clicking an unread item in unread mode', async () => {
    const now = Date.now();
    await db.feeds.add({
      id: 'feed-unread-1',
      url: 'https://example.test/rss',
      title: 'Test Feed',
      updateInterval: 30,
      lastFetchTime: now,
      lastFetchStatus: 'success',
      unreadCount: 2,
      createdAt: now,
      updatedAt: now,
    });
    await db.articles.bulkAdd([
      {
        id: 'unread-1',
        feedId: 'feed-unread-1',
        title: 'Unread Story One',
        link: 'https://example.test/u1',
        content: '<p>Full unread story content</p>',
        pubDate: now,
        guid: 'unread-1',
        isRead: false,
        isStarred: false,
        createdAt: now,
      },
      {
        id: 'unread-2',
        feedId: 'feed-unread-1',
        title: 'Unread Story Two',
        link: 'https://example.test/u2',
        content: '<p>Second unread story</p>',
        pubDate: now - 1000,
        guid: 'unread-2',
        isRead: false,
        isStarred: false,
        createdAt: now,
      },
    ]);

    await updateSettings({ autoFetchFullContent: false });
    const loadedSettings = await import('../src/lib/storage/db').then(m => m.getSettings());
    const feeds = await db.feeds.toArray();
    useAppStore.setState({ settings: loadedSettings, feeds });
    useAppStore.getState().setUIState({
      filterBy: 'unread',
      selectedFeedId: 'feed-unread-1',
      selectedFolderId: undefined,
      selectedArticleId: undefined,
      searchQuery: '',
      viewMode: 'list',
      sortBy: 'date-desc',
    });

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <>
            <ArticleList />
            <ArticleReader />
          </>
        )
      );
      await vi.waitFor(() => expect(host.textContent).toContain('Unread Story One'));

      const firstItem = [...host.querySelectorAll('h3')].find(h => h.textContent === 'Unread Story One');
      expect(firstItem).toBeTruthy();
      await act(async () => firstItem.click());

      await vi.waitFor(() => {
        expect(host.textContent).not.toContain('articleReader.selectArticle');
        expect(host.querySelector('article')?.textContent).toContain('Full unread story content');
      });
      expect(useAppStore.getState().uiState.selectedArticleId).toBe('unread-1');

      // Even if a list reload happens while in unread mode, the open article must stay visible
      await act(async () => {
        window.dispatchEvent(new CustomEvent('chrome-rss-reload-list'));
        await new Promise(r => setTimeout(r, 30));
      });
      expect(useAppStore.getState().uiState.selectedArticleId).toBe('unread-1');
      expect(host.querySelector('article')?.textContent).toContain('Full unread story content');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('omits empty footer row in default list view when top meta exists and there are no tags or AI summary', async () => {
    const now = Date.now();
    await db.articles.bulkAdd([
      {
        id: 'compact-row-1',
        feedId: 'feed-meta-1',
        title: 'Short Item Without Tags',
        author: '歸藏',
        link: 'https://example.test/short',
        description: '<p>欢迎收看第 200 期 AIGC 周刊</p>',
        pubDate: now,
        guid: 'compact-row-1',
        isRead: false,
        isStarred: false,
        createdAt: now,
      },
      {
        id: 'tagged-row-2',
        feedId: 'feed-meta-1',
        title: 'Tagged Item',
        author: '阮一峰',
        link: 'https://example.test/tagged',
        description: '<p>带有标签的内容</p>',
        tags: ['人工智能'],
        pubDate: now - 1000,
        guid: 'tagged-row-2',
        isRead: false,
        isStarred: false,
        createdAt: now,
      },
    ]);

    useAppStore.getState().setUIState({
      filterBy: 'all',
      selectedFeedId: 'feed-meta-1',
      selectedFolderId: undefined,
      selectedArticleId: undefined,
      searchQuery: '',
      viewMode: 'list',
      sortBy: 'date-desc',
    });

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<ArticleList />));
      await vi.waitFor(() => expect(host.textContent).toContain('Short Item Without Tags'));

      const shortHeading = [...host.querySelectorAll('h3')].find(
        h => h.textContent === 'Short Item Without Tags'
      );
      const shortBodyCol = shortHeading?.parentElement;
      expect(shortBodyCol).toBeTruthy();
      // Only top meta row, h3, and excerpt p — no extra footer row after excerpt
      expect(shortBodyCol.lastElementChild?.tagName).toBe('P');
      expect(shortBodyCol.querySelector('[aria-label="Star"]')).toBeTruthy();

      // Clicking the quick-action star button in the top meta row still toggles star
      await act(async () => {
        shortBodyCol.querySelector('[aria-label="Star"]').click();
      });
      await vi.waitFor(async () => {
        expect((await db.articles.get('compact-row-1'))?.isStarred).toBe(true);
      });

      const taggedHeading = [...host.querySelectorAll('h3')].find(
        h => h.textContent === 'Tagged Item'
      );
      const taggedBodyCol = taggedHeading?.parentElement;
      expect(taggedBodyCol?.lastElementChild?.tagName).toBe('DIV');
      expect(taggedBodyCol?.textContent).toContain('人工智能');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('enhances reader images (LCP priority, inline exclusion), internal #anchor links, and deduplicates TOC ids', async () => {
    const now = Date.now();
    await db.articles.add({
      id: 'art-ergo-1',
      feedId: 'feed-1',
      title: 'Ergonomics Test',
      link: 'https://example.test/ergo',
      content: `
        <h2 id="sec">Overview</h2>
        <p><a href="#footnote-1">Jump to footnote</a></p>
        <p><img src="https://img.shields.io/badge/build-passing-green" alt="badge"></p>
        <p><img src="https://example.test/icon.png" width="16" height="16" alt="icon"></p>
        <p><img src="https://example.test/hero.jpg" alt="Hero"></p>
        <p><img src="https://example.test/second.jpg" alt="Second"></p>
        <h2 id="sec">Overview</h2>
        <h2>Summary</h2>
        <p id="footnote-1">Footnote detail</p>
      `,
      pubDate: now,
      guid: 'art-ergo-1',
      isRead: false,
      isStarred: false,
      createdAt: now,
    });

    await updateSettings({ autoFetchFullContent: false });
    const loadedSettings = await import('../src/lib/storage/db').then(m => m.getSettings());
    useAppStore.setState({ settings: loadedSettings });
    useAppStore.getState().setUIState({ selectedArticleId: 'art-ergo-1' });

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<ArticleReader />));
      await vi.waitFor(() => expect(host.querySelector('article img.article-image')).toBeTruthy());

      // 1. Inline badge & 16x16 icon get .article-image-inline and are NOT lightbox triggers
      const inlineImgs = host.querySelectorAll('article img.article-image-inline');
      expect(inlineImgs).toHaveLength(2);
      expect(inlineImgs[0].getAttribute('role')).toBeNull();

      // 2. First content image gets fetchpriority="high" without loading="lazy"; second gets loading="lazy"
      const contentImgs = host.querySelectorAll('article img.article-image');
      expect(contentImgs).toHaveLength(2);
      expect(contentImgs[0].getAttribute('fetchpriority')).toBe('high');
      expect(contentImgs[0].getAttribute('loading')).toBeNull();
      expect(contentImgs[1].getAttribute('loading')).toBe('lazy');
      expect(contentImgs[1].getAttribute('fetchpriority')).toBeNull();

      // 3. Internal #anchor link does NOT get target="_blank"
      const anchor = host.querySelector('article a[href="#footnote-1"]');
      expect(anchor?.getAttribute('target')).toBeNull();

      // 4. Duplicate heading IDs are deduplicated for TOC
      const h2s = host.querySelectorAll('article h2');
      expect(h2s[0].id).toBe('sec');
      expect(h2s[1].id).toBe('sec-2');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
