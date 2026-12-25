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

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: key => key }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('react-virtuoso', () => ({
  Virtuoso: React.forwardRef(({ data, itemContent }, _ref) =>
    data.map((article, i) => <React.Fragment key={article.id}>{itemContent(i, article)}</React.Fragment>)
  ),
}));

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    media: '(prefers-color-scheme: dark)',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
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
    db.folders.clear(),
    db.articles.clear(),
    db.articleDocuments.clear(),
    db.articleArtifacts.clear(),
    db.digests.clear(),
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

  it('renders a direct GitHub repository link in Toolbar', async () => {
    const { Toolbar } = await import('../src/components/layout/Toolbar');
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<Toolbar />));
      const ghLink = host.querySelector('a[href="https://github.com/Michaelooo/chrome-rss"]');
      expect(ghLink).toBeTruthy();
      expect(ghLink.getAttribute('target')).toBe('_blank');
      expect(ghLink.getAttribute('rel')).toBe('noopener noreferrer');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('resolves DigestView article clicks (even with legacy mismatched articleId) and opens ArticleReader', async () => {
    const { DigestView } = await import('../src/components/layout/DigestView');
    const { getLocalDateString } = await import('../src/lib/utils');
    const today = getLocalDateString();
    const now = Date.now();

    await db.feeds.add({
      id: 'feed-digest-1',
      url: 'https://example.test/digest.xml',
      title: 'Digest Feed',
      updateInterval: 30,
      lastFetchTime: now,
      lastFetchStatus: 'success',
      unreadCount: 1,
      createdAt: now,
      updatedAt: now,
    });
    await db.articles.add({
      id: 'real-art-99',
      feedId: 'feed-digest-1',
      title: 'DeepSeek Flash Release',
      link: 'https://example.test/deepseek-flash',
      content: '<p>Detailed DeepSeek Flash benchmark body.</p>',
      pubDate: now,
      guid: 'real-art-99',
      isRead: false,
      isStarred: false,
      createdAt: now,
    });
    await db.digests.add({
      id: 'digest-today-1',
      date: today,
      overview: '今日聚焦大模型推理加速。',
      themes: ['大模型', '推理'],
      sourceArticleCount: 12,
      items: [
        {
          articleId: 'legacy-hallucinated-id',
          title: 'DeepSeek 发布 Flash 模型',
          originalTitle: 'DeepSeek Flash Release',
          summary: '推理速度大幅提升。',
          reason: '代表新一代低延迟推理方向',
          tags: ['大模型'],
          feedTitle: 'Digest Feed',
          feedId: 'feed-digest-1',
          importance: 'high',
          link: 'https://example.test/deepseek-flash',
          pubDate: now,
        },
      ],
      model: 'gpt-4o',
      generatedAt: now,
      createdAt: now,
    });

    await updateSettings({ autoFetchFullContent: false });
    const loadedSettings = await import('../src/lib/storage/db').then(m => m.getSettings());
    useAppStore.setState({ settings: loadedSettings, feeds: await db.feeds.toArray() });
    useAppStore.getState().setUIState({ specialView: 'digest', selectedArticleId: undefined });

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          useAppStore.getState().uiState.specialView === 'digest' ? <DigestView /> : <ArticleReader />
        )
      );
      await vi.waitFor(() => expect(host.textContent).toContain('今日聚焦大模型推理加速。'));
      expect(host.textContent).toContain('DeepSeek 发布 Flash 模型');
      expect(host.textContent).toContain('代表新一代低延迟推理方向');

      const readBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('阅读正文'));
      expect(readBtn).toBeTruthy();
      await act(async () => readBtn.click());

      await vi.waitFor(() => expect(useAppStore.getState().uiState.selectedArticleId).toBe('real-art-99'));
      expect(useAppStore.getState().uiState.specialView).toBeUndefined();

      await act(async () => root.render(<ArticleReader />));
      await vi.waitFor(() =>
        expect(host.querySelector('article')?.textContent).toContain('Detailed DeepSeek Flash benchmark body.')
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('shows unread indicator on Sidebar daily digest tab and clears it on click', async () => {
    const { Sidebar } = await import('../src/components/layout/Sidebar');
    const { getLocalDateString } = await import('../src/lib/utils');
    localStorage.removeItem('rss-digest-last-seen');

    const today = getLocalDateString();
    const now = Date.now();
    await db.digests.add({
      id: 'digest-sidebar-1',
      date: today,
      items: [
        {
          articleId: 'a1',
          title: 'Item 1',
          summary: 'Summary 1',
          feedTitle: 'Feed',
          feedId: 'f1',
          importance: 'high',
          link: 'https://example.test/1',
        },
        {
          articleId: 'a2',
          title: 'Item 2',
          summary: 'Summary 2',
          feedTitle: 'Feed',
          feedId: 'f1',
          importance: 'medium',
          link: 'https://example.test/2',
        },
      ],
      model: 'gpt-4o',
      generatedAt: now,
      createdAt: now,
    });

    useAppStore.getState().setUIState({ specialView: undefined, selectedFeedId: undefined });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<Sidebar />));
      await vi.waitFor(() => expect(host.querySelector('[aria-label="今日简报未读"]')).toBeTruthy());
      const digestBtn = host.querySelector('[title="今日简报已生成"]');
      expect(digestBtn).toBeTruthy();
      expect(digestBtn.textContent).toContain('2');

      await act(async () => digestBtn.click());
      await vi.waitFor(() => expect(host.querySelector('[aria-label="今日简报未读"]')).toBeNull());
      expect(useAppStore.getState().uiState.specialView).toBe('digest');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('fires only one error toast when clicking 阅读正文 on an unresolvable legacy item', async () => {
    const { DigestView } = await import('../src/components/layout/DigestView');
    const { ToastProvider } = await import('../src/components/ui/Toast');
    const { getLocalDateString } = await import('../src/lib/utils');

    const today = getLocalDateString();
    const now = Date.now();
    await db.digests.add({
      id: 'digest-unresolvable-1',
      date: today,
      items: [
        {
          articleId: 'missing-id',
          title: 'Completely Unrelated Missing Title',
          summary: 'No matching article exists in local storage.',
          feedTitle: 'Missing Feed',
          feedId: 'missing-feed',
          importance: 'high',
          link: '',
        },
      ],
      model: 'gpt-4o',
      generatedAt: now,
      createdAt: now,
    });

    useAppStore.setState({ feeds: [] });
    useAppStore.getState().setUIState({ specialView: 'digest', selectedArticleId: undefined });

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <ToastProvider>
            <DigestView />
          </ToastProvider>
        )
      );
      await vi.waitFor(() => expect(host.textContent).toContain('Completely Unrelated Missing Title'));

      const readBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('阅读正文'));
      expect(readBtn).toBeTruthy();

      const toastEvents = [];
      const onToast = e => toastEvents.push(e.detail);
      window.addEventListener('chrome-rss-toast', onToast);
      try {
        await act(async () => readBtn.click());
        await vi.waitFor(() => {
          const toasts = [...host.querySelectorAll('li')].filter(el =>
            el.textContent?.includes('未找到对应的本地文章')
          );
          expect(toasts).toHaveLength(1);
          expect(toasts[0].textContent).toContain('刷新简报');
        });
        expect(toastEvents).toHaveLength(1);
      } finally {
        window.removeEventListener('chrome-rss-toast', onToast);
      }
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('fuzzy-matches legacy digest items without link/originalTitle and shows upgrade banner', async () => {
    const { DigestView } = await import('../src/components/layout/DigestView');
    const { ArticleReader } = await import('../src/components/layout/ArticleReader');
    const { getLocalDateString } = await import('../src/lib/utils');

    const today = getLocalDateString();
    const now = Date.now();
    await db.feeds.add({
      id: 'feed-jqzx',
      url: 'https://example.test/jqzx.xml',
      title: '机器之心',
      updateInterval: 30,
      lastFetchTime: now,
      lastFetchStatus: 'success',
      unreadCount: 1,
      createdAt: now,
      updatedAt: now,
    });
    await db.articles.add({
      id: 'real-jqzx-1',
      feedId: 'feed-jqzx',
      title: '深度解析 DeepSeek-V3.1-Flash：Terminal-Bench 评测实测',
      link: 'https://example.test/deepseek-v31-flash',
      content: '<p>Full benchmark report for DeepSeek-V3.1-Flash.</p>',
      pubDate: now,
      guid: 'real-jqzx-1',
      isRead: false,
      isStarred: false,
      createdAt: now,
    });
    await db.digests.add({
      id: 'digest-legacy-fuzzy-1',
      date: today,
      items: [
        {
          articleId: 'legacy-1',
          title: 'DeepSeek 发布开源 Flash 模型，智能体任务表现大幅提升',
          summary: 'DeepSeek-V3.1-Flash 在 Terminal-Bench 上取得显著提升。',
          feedTitle: '机器之心',
          feedId: 'wrong-feed-id',
          importance: 'high',
          link: '',
        },
      ],
      model: 'gpt-4o',
      generatedAt: now,
      createdAt: now,
    });

    await updateSettings({ autoFetchFullContent: false });
    const loadedSettings = await import('../src/lib/storage/db').then(m => m.getSettings());
    useAppStore.setState({ settings: loadedSettings, feeds: await db.feeds.toArray() });
    useAppStore.getState().setUIState({ specialView: 'digest', selectedArticleId: undefined });

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          useAppStore.getState().uiState.specialView === 'digest' ? <DigestView /> : <ArticleReader />
        )
      );
      await vi.waitFor(() =>
        expect(host.textContent).toContain('当前为旧版缓存简报，建议重新生成以获取今日总览并精确关联本地原文。')
      );

      const readBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('阅读正文'));
      expect(readBtn).toBeTruthy();
      await act(async () => readBtn.click());

      await vi.waitFor(() => expect(useAppStore.getState().uiState.selectedArticleId).toBe('real-jqzx-1'));
      await act(async () => root.render(<ArticleReader />));
      await vi.waitFor(() =>
        expect(host.querySelector('article')?.textContent).toContain('Full benchmark report for DeepSeek-V3.1-Flash.')
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('supports PopupApp 3-tab triage, inline preview, mark-all-read with undo, quick-subscribe, and tab reuse', async () => {
    const { PopupApp, openReaderPage } = await import('../src/pages/popup/PopupApp');
    const { getLocalDateString } = await import('../src/lib/utils');

    const now = Date.now();
    const today = getLocalDateString();
    await db.feeds.add({
      id: 'popup-feed-1',
      url: 'https://example.test/popup.xml',
      title: 'InfoQ',
      updateInterval: 30,
      lastFetchTime: now,
      lastFetchStatus: 'success',
      unreadCount: 2,
      createdAt: now,
      updatedAt: now,
    });
    await db.articles.bulkAdd([
      {
        id: 'popup-art-1',
        feedId: 'popup-feed-1',
        title: 'A2UI 1.0 Released',
        link: 'https://example.test/a2ui',
        description: '<p>Google announces A2UI 1.0 for agentic UIs.</p>',
        summary: { text: 'AI 提炼：支持双向函数调用。', generatedAt: now },
        pubDate: now,
        guid: 'popup-art-1',
        isRead: false,
        isStarred: false,
        createdAt: now,
      },
      {
        id: 'popup-art-2',
        feedId: 'popup-feed-1',
        title: 'Starred Deep Dive',
        link: 'https://example.test/starred',
        description: '<p>Saved reading notes.</p>',
        pubDate: now - 1000,
        guid: 'popup-art-2',
        isRead: false,
        isStarred: true,
        starredAt: now,
        createdAt: now,
      },
    ]);
    await db.digests.add({
      id: 'popup-digest-1',
      date: today,
      overview: '今日聚焦智能体界面协议。',
      themes: ['Agent UI'],
      items: [
        {
          articleId: 'popup-art-1',
          title: 'A2UI 1.0 正式发布',
          summary: '支持双向函数调用。',
          feedTitle: 'InfoQ',
          feedId: 'popup-feed-1',
          importance: 'high',
          link: 'https://example.test/a2ui',
        },
      ],
      model: 'gpt-4o',
      generatedAt: now,
      createdAt: now,
    });

    const tabsQuery = vi.fn(async () => [
      { id: 42, windowId: 7, url: 'chrome-extension://ext-id/index.html' },
    ]);
    const tabsUpdate = vi.fn(async () => ({}));
    const tabsCreate = vi.fn(async () => ({}));
    const windowsUpdate = vi.fn(async () => ({}));
    vi.stubGlobal('chrome', {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome?.runtime,
        getURL: path => `chrome-extension://ext-id/${path}`,
        openOptionsPage: vi.fn(),
        sendMessage: vi.fn(),
      },
      tabs: { query: tabsQuery, update: tabsUpdate, create: tabsCreate },
      windows: { update: windowsUpdate },
      action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
    });

    await openReaderPage('view=digest');
    expect(tabsQuery).toHaveBeenCalledWith({ url: 'chrome-extension://ext-id/index.html*' });
    expect(tabsUpdate).toHaveBeenCalledWith(42, {
      url: 'chrome-extension://ext-id/index.html#view=digest',
      active: true,
    });
    expect(tabsCreate).not.toHaveBeenCalled();

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<PopupApp />));
      await vi.waitFor(() => expect(host.textContent).toContain('A2UI 1.0 Released'));

      // Toggle inline preview
      const previewBtn = host.querySelector('button[aria-label="popup.preview"]');
      expect(previewBtn).toBeTruthy();
      await act(async () => previewBtn.click());
      expect(host.textContent).toContain('AI 提炼：支持双向函数调用。');

      // Toggle quick-subscribe form
      const quickAddBtn = host.querySelector('button[aria-label="popup.quickAdd"]');
      await act(async () => quickAddBtn.click());
      expect(host.querySelector('#popup-quick-add-url')).toBeTruthy();

      // Mark all read and undo
      const markAllBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('popup.markAllRead'));
      await act(async () => markAllBtn.click());
      await vi.waitFor(() => expect(host.textContent).toContain('popup.markedAllRead'));
      expect((await db.articles.get('popup-art-1')).isRead).toBe(true);

      const undoBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('common.undo'));
      await act(async () => undoBtn.click());
      await vi.waitFor(async () => expect((await db.articles.get('popup-art-1')).isRead).toBe(false));

      // Switch tabs via ArrowRight keyboard navigation -> Digest -> Starred
      const unreadTab = host.querySelector('#popup-tab-unread');
      await act(async () => {
        unreadTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      });
      await vi.waitFor(() => expect(host.textContent).toContain('今日聚焦智能体界面协议。'));
      expect(host.querySelector('#popup-tab-digest')?.getAttribute('aria-selected')).toBe('true');

      const starredTab = host.querySelector('#popup-tab-starred');
      await act(async () => starredTab.click());
      await vi.waitFor(() => expect(host.textContent).toContain('Starred Deep Dive'));
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('parses #view=digest and #view=starred hash deep-links in MainLayout', async () => {
    const { MainLayout } = await import('../src/components/layout/MainLayout');
    window.location.hash = '#view=digest';

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<MainLayout />));
      await vi.waitFor(() => expect(useAppStore.getState().uiState.specialView).toBe('digest'));

      await act(async () => {
        window.location.hash = '#view=starred';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
      await vi.waitFor(() => {
        const state = useAppStore.getState().uiState;
        expect(state.specialView).toBeUndefined();
        expect(state.filterBy).toBe('starred');
      });
    } finally {
      window.location.hash = '';
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('discovers feeds on active tab in PopupApp and supports one-click subscribe', async () => {
    const { PopupApp } = await import('../src/pages/popup/PopupApp');
    const { feedFetcher } = await import('../src/lib/fetcher/feed-fetcher');

    const tabsQuery = vi.fn(async () => [
      { id: 7, windowId: 1, url: 'https://github.com/Michaelooo/chrome-rss/releases' },
    ]);
    vi.stubGlobal('chrome', {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome?.runtime,
        getURL: path => `chrome-extension://ext-id/${path}`,
        openOptionsPage: vi.fn(),
        sendMessage: vi.fn(() => Promise.resolve()),
      },
      tabs: { query: tabsQuery, update: vi.fn(), create: vi.fn() },
      windows: { update: vi.fn() },
      action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        '<html><head><link rel="alternate" type="application/atom+xml" title="chrome-rss Release Notes" href="https://github.com/Michaelooo/chrome-rss/releases.atom" /></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      )
    );
    const subscribeSpy = vi.spyOn(feedFetcher, 'subscribe').mockImplementationOnce(async (url, _folder, fallback) => {
      const now = Date.now();
      return db.feeds.add({
        id: 'discovered-release-feed',
        url,
        title: fallback?.title || url,
        updateInterval: 30,
        lastFetchTime: now,
        lastFetchStatus: 'success',
        unreadCount: 1,
        createdAt: now,
        updatedAt: now,
      });
    });

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<PopupApp />));
      await vi.waitFor(() => expect(host.textContent).toContain('chrome-rss Release Notes'));

      const section = host.querySelector('section[aria-label*="popup.discoveredCount"]');
      expect(section).toBeTruthy();
      const subscribeBtn = [...section.querySelectorAll('button')].find(b =>
        b.textContent?.includes('popup.subscribe')
      );
      expect(subscribeBtn).toBeTruthy();

      await act(async () => subscribeBtn.click());
      await vi.waitFor(() => expect(subscribeSpy).toHaveBeenCalledTimes(1));
      expect(subscribeSpy).toHaveBeenCalledWith(
        'https://github.com/Michaelooo/chrome-rss/releases.atom',
        undefined,
        {
          title: 'chrome-rss Release Notes',
          htmlUrl: 'https://github.com/Michaelooo/chrome-rss/releases',
        }
      );
      await vi.waitFor(() => expect(section.textContent).toContain('popup.subscribed'));
      expect(await db.feeds.get('discovered-release-feed')).toBeTruthy();

      // Reopen PopupApp: already-subscribed feed stays hidden during auto discovery
      await act(async () => root.unmount());
      fetchSpy.mockResolvedValueOnce(
        new Response(
          '<html><head><link rel="alternate" type="application/atom+xml" title="chrome-rss Release Notes" href="https://github.com/Michaelooo/chrome-rss/releases.atom" /></head></html>',
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        )
      );
      const reopenRoot = createRoot(host);
      try {
        await act(async () => reopenRoot.render(<PopupApp />));
        await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
        expect(host.querySelector('section[aria-label*="popup.discoveredCount"]')).toBeNull();

        // Manual discovery inside quick-add reveals the already-subscribed feed
        fetchSpy.mockResolvedValueOnce(
          new Response(
            '<html><head><link rel="alternate" type="application/atom+xml" title="chrome-rss Release Notes" href="https://github.com/Michaelooo/chrome-rss/releases.atom" /></head></html>',
            { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          )
        );
        const quickAddBtn = host.querySelector('button[aria-label="popup.quickAdd"]');
        await act(async () => quickAddBtn.click());
        const discoverBtn = [...host.querySelectorAll('button')].find(b =>
          b.textContent?.includes('popup.discoverFeeds')
        );
        expect(discoverBtn).toBeTruthy();
        await act(async () => discoverBtn.click());
        await vi.waitFor(() => {
          const reopenedSection = host.querySelector('section[aria-label*="popup.discoveredCount"]');
          expect(reopenedSection).toBeTruthy();
          expect(reopenedSection.textContent).toContain('popup.subscribed');
        });
      } finally {
        await act(async () => reopenRoot.unmount());
      }
    } finally {
      fetchSpy.mockRestore();
      subscribeSpy.mockRestore();
      host.remove();
    }
  });
});


it('refreshes only the feeds selected with Cmd and Shift in the sidebar', async () => {
  const { Sidebar } = await import('../src/components/layout/Sidebar');
  const feeds = ['One', 'Two', 'Three', 'Four'].map((title, index) => ({
    id: title, title, url: 'https://example.test/' + index, sortOrder: index,
    unreadCount: 0, lastFetchTime: 1, updateInterval: 30, lastFetchStatus: 'success',
  }));
  useAppStore.getState().replaceFeeds(feeds);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const click = async (title, keys = {}) => {
    const el = host.querySelector(`button[title="${title}"], button[aria-label="${title}"]`);
    expect(el).toBeTruthy();
    await act(async () => el.dispatchEvent(new MouseEvent('click', { bubbles: true, ...keys })));
  };
  try {
    await act(async () => root.render(<Sidebar />));
    await click('One');
    await click('Three', { shiftKey: true });
    await click('Two', { metaKey: true });
    await click('sidebar.refreshSelected');
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
      { type: 'UPDATE_FEEDS', feedIds: ['One', 'Three'] }, expect.any(Function)
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useAppStore.getState().replaceFeeds([]);
  }
});

it('applies feed context-menu actions to the whole existing multi-selection', async () => {
  const { Sidebar } = await import('../src/components/layout/Sidebar');
  const now = Date.now();
  const feeds = ['One', 'Two'].map((title, index) => ({
    id: title, title, url: `https://example.test/${index}`, sortOrder: index,
    unreadCount: 1, lastFetchTime: now, updateInterval: 30, lastFetchStatus: 'success',
    createdAt: now, updatedAt: now,
  }));
  await db.feeds.bulkPut(feeds);
  useAppStore.getState().replaceFeeds(feeds);
  await db.articles.bulkPut(feeds.map(feed => ({
    id: `article-${feed.id}`, feedId: feed.id, title: feed.title,
    link: `https://example.test/${feed.id}`, guid: feed.id, pubDate: now,
    isRead: false, isStarred: false, createdAt: now,
  })));

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const clickFeed = async (title, keys = {}) => {
    const el = host.querySelector(`button[title="${title}"]`);
    expect(el).toBeTruthy();
    await act(async () => el.dispatchEvent(new MouseEvent('click', { bubbles: true, ...keys })));
  };
  const openMenu = async title => {
    const el = host.querySelector(`button[title="${title}"]`);
    await act(async () => el.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, clientX: 10, clientY: 10,
    })));
    expect(document.querySelector('[role="menu"]')).toBeTruthy();
  };
  const clickMenuItem = async label => {
    const item = [...document.querySelectorAll('[role="menuitem"]')]
      .find(button => button.textContent === label);
    expect(item).toBeTruthy();
    await act(async () => item.click());
  };

  try {
    await act(async () => root.render(<Sidebar />));
    await clickFeed('One');
    await clickFeed('Two', { metaKey: true });

    await openMenu('Two');
    const menuText = document.querySelector('[role="menu"]').textContent;
    expect(menuText).toContain('sidebar.refreshSelectedFeeds');
    expect(menuText).toContain('sidebar.markSelectedRead');
    expect(menuText).toContain('sidebar.moveSelectedFeeds');
    expect(menuText).toContain('sidebar.deleteSelectedItems');
    expect(menuText).toContain('sidebar.clearSelection');
    expect(menuText).not.toContain('sidebar.edit');

    await clickMenuItem('sidebar.refreshSelectedFeeds');
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
      { type: 'UPDATE_FEEDS', feedIds: ['One', 'Two'] }, expect.any(Function)
    );

    await openMenu('Two');
    await clickMenuItem('sidebar.markSelectedRead');
    await vi.waitFor(async () => {
      expect((await db.articles.get('article-One')).isRead).toBe(true);
      expect((await db.articles.get('article-Two')).isRead).toBe(true);
    });

    await openMenu('Two');
    await clickMenuItem('sidebar.moveSelectedFeeds');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('moveFeeds.title');
    const cancelMove = [...document.querySelectorAll('button')]
      .find(button => button.textContent === 'common.cancel');
    await act(async () => cancelMove.click());

    await openMenu('Two');
    await clickMenuItem('sidebar.deleteSelectedItems');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('sidebar.confirmDeleteFeeds');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useAppStore.getState().replaceFeeds([]);
  }
});

it('keeps the single-feed context-menu refresh path for an unselected feed', async () => {
  const { Sidebar } = await import('../src/components/layout/Sidebar');
  const feed = {
    id: 'One', title: 'One', url: 'https://example.test/one', sortOrder: 0,
    unreadCount: 0, lastFetchTime: Date.now(), updateInterval: 30, lastFetchStatus: 'success',
  };
  useAppStore.getState().replaceFeeds([feed]);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Sidebar />));
    const button = host.querySelector('button[title="One"]');
    await act(async () => button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })));
    const refresh = [...document.querySelectorAll('[role="menuitem"]')]
      .find(item => item.textContent === 'sidebar.refreshFeed');
    await act(async () => refresh.click());
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
      { type: 'UPDATE_FEED', feedId: 'One' }, expect.any(Function)
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useAppStore.getState().replaceFeeds([]);
  }
});

it('selects contiguous empty folders with Shift and batch-deletes them from the folder context menu', async () => {
  const { Sidebar } = await import('../src/components/layout/Sidebar');
  const now = Date.now();
  const folders = ['Empty1', 'Empty2', 'Empty3', 'Empty4'].map((name, order) => ({
    id: name, name, order, isExpanded: true, createdAt: now, updatedAt: now,
  }));
  await db.folders.bulkPut(folders);
  useAppStore.getState().replaceFolders(folders);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const getFolderButton = name => [...host.querySelectorAll('button')]
    .find(button => button.textContent === name);
  const clickFolder = async (name, keys = {}) => {
    const button = getFolderButton(name);
    expect(button).toBeTruthy();
    await act(async () => button.dispatchEvent(new MouseEvent('click', { bubbles: true, ...keys })));
  };
  try {
    await act(async () => root.render(<Sidebar />));
    await clickFolder('Empty1');
    await clickFolder('Empty3', { shiftKey: true });

    expect(getFolderButton('Empty1').getAttribute('aria-pressed')).toBe('true');
    expect(getFolderButton('Empty2').getAttribute('aria-pressed')).toBe('true');
    expect(getFolderButton('Empty3').getAttribute('aria-pressed')).toBe('true');
    expect(getFolderButton('Empty4').getAttribute('aria-pressed')).toBe('false');
    expect(host.textContent).toContain('sidebar.selectedFoldersCount');
    expect(host.querySelector('button[aria-label="sidebar.refreshSelected"]')).toBeNull();
    expect(host.querySelector('button[aria-label="sidebar.moveSelected"]')).toBeNull();

    await act(async () => getFolderButton('Empty2').dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, clientX: 12, clientY: 12,
    })));
    const menu = document.querySelector('[role="menu"]');
    expect(menu).toBeTruthy();
    expect(menu.textContent).toContain('sidebar.deleteSelectedItems');
    expect(menu.textContent).toContain('sidebar.clearSelection');
    expect(menu.textContent).not.toContain('sidebar.refreshSelectedFeeds');
    expect(menu.textContent).not.toContain('sidebar.moveSelectedFeeds');

    const deleteItem = [...document.querySelectorAll('[role="menuitem"]')]
      .find(item => item.textContent === 'sidebar.deleteSelectedItems');
    await act(async () => deleteItem.click());

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('sidebar.confirmDeleteFolders');
    const confirmButton = [...dialog.querySelectorAll('button')]
      .find(button => button.textContent === 'common.delete');
    await act(async () => confirmButton.click());

    await vi.waitFor(async () => {
      expect(await db.folders.toCollection().primaryKeys()).toEqual(['Empty4']);
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useAppStore.getState().replaceFeeds([]);
    useAppStore.getState().replaceFolders([]);
  }
});

it('does not resurrect a Ctrl-deselected empty folder as anchor on the next Ctrl click', async () => {
  const { Sidebar } = await import('../src/components/layout/Sidebar');
  const now = Date.now();
  const folders = ['Empty1', 'Empty2', 'Empty3'].map((name, order) => ({
    id: name, name, order, isExpanded: true, createdAt: now, updatedAt: now,
  }));
  useAppStore.getState().replaceFolders(folders);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const getFolderButton = name => [...host.querySelectorAll('button')]
    .find(button => button.textContent === name);
  const clickFolder = async (name, keys = {}) => {
    const button = getFolderButton(name);
    expect(button).toBeTruthy();
    await act(async () => button.dispatchEvent(new MouseEvent('click', { bubbles: true, ...keys })));
  };
  try {
    await act(async () => root.render(<Sidebar />));
    await clickFolder('Empty1');
    await clickFolder('Empty2', { ctrlKey: true });
    await clickFolder('Empty2', { ctrlKey: true });
    await clickFolder('Empty1', { ctrlKey: true });
    await clickFolder('Empty3', { ctrlKey: true });

    expect(getFolderButton('Empty1').getAttribute('aria-pressed')).toBe('false');
    expect(getFolderButton('Empty2').getAttribute('aria-pressed')).toBe('false');
    expect(getFolderButton('Empty3').getAttribute('aria-pressed')).toBe('true');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useAppStore.getState().replaceFolders([]);
  }
});

it('supports mixed feed + empty folder deletion and multi-folder refresh/promote via context menu', async () => {
  const { Sidebar } = await import('../src/components/layout/Sidebar');
  const now = Date.now();
  const folders = [
    { id: 'f1', name: 'Folder1', order: 0, isExpanded: true, createdAt: now, updatedAt: now },
    { id: 'f2', name: 'Folder2', order: 1, isExpanded: true, createdAt: now, updatedAt: now },
    { id: 'empty', name: 'Empty', order: 2, isExpanded: true, createdAt: now, updatedAt: now },
  ];
  const feeds = [
    { id: 's1', title: 'Sub1', url: 'https://example.test/s1', folderId: 'f1', sortOrder: 0, unreadCount: 0, lastFetchTime: now, updateInterval: 30, lastFetchStatus: 'success', createdAt: now, updatedAt: now },
    { id: 's2', title: 'Sub2', url: 'https://example.test/s2', folderId: 'f2', sortOrder: 0, unreadCount: 0, lastFetchTime: now, updateInterval: 30, lastFetchStatus: 'success', createdAt: now, updatedAt: now },
    { id: 'rootFeed', title: 'RootFeed', url: 'https://example.test/root', sortOrder: 1, unreadCount: 0, lastFetchTime: now, updateInterval: 30, lastFetchStatus: 'success', createdAt: now, updatedAt: now },
  ];
  await db.folders.bulkPut(folders);
  await db.feeds.bulkPut(feeds);
  useAppStore.getState().replaceFolders(folders);
  useAppStore.getState().replaceFeeds(feeds);

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const getFolderButton = name => [...host.querySelectorAll('button')]
    .find(button => button.textContent === name);
  const clickFolder = async (name, keys = {}) => {
    await act(async () => getFolderButton(name).dispatchEvent(new MouseEvent('click', { bubbles: true, ...keys })));
  };
  const openFolderMenu = async name => {
    await act(async () => getFolderButton(name).dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, clientX: 16, clientY: 16,
    })));
  };
  const clickMenuItem = async label => {
    const item = [...document.querySelectorAll('[role="menuitem"]')]
      .find(button => button.textContent === label);
    expect(item).toBeTruthy();
    await act(async () => item.click());
  };
  const confirmDialog = async expectedText => {
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(expectedText);
    const confirmButton = [...dialog.querySelectorAll('button')]
      .find(button => button.textContent === 'common.delete');
    await act(async () => confirmButton.click());
  };

  try {
    await act(async () => root.render(<Sidebar />));
    // Multi-selected non-empty folders: refresh descendant feeds, then delete folders only (promoting feeds to root)
    await clickFolder('Folder1');
    await clickFolder('Folder2', { metaKey: true });
    await openFolderMenu('Folder2');
    await clickMenuItem('sidebar.refreshSelectedFeeds');
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
      { type: 'UPDATE_FEEDS', feedIds: ['s1', 's2'] }, expect.any(Function)
    );

    await openFolderMenu('Folder2');
    await clickMenuItem('sidebar.deleteSelectedItems');
    await confirmDialog('sidebar.confirmDeleteFolders');
    await vi.waitFor(async () => {
      expect(await db.folders.toCollection().primaryKeys()).toEqual(['empty']);
      expect((await db.feeds.get('s1'))?.folderId).toBeUndefined();
      expect((await db.feeds.get('s2'))?.folderId).toBeUndefined();
    });

    // Mixed selection: feed + empty folder deleted together via folder context menu
    const rootFeedButton = host.querySelector('button[title="RootFeed"]');
    await act(async () => rootFeedButton.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await clickFolder('Empty', { ctrlKey: true });
    expect(host.textContent).toContain('sidebar.selectedMixedCount');

    await openFolderMenu('Empty');
    await clickMenuItem('sidebar.deleteSelectedItems');
    await confirmDialog('sidebar.confirmDeleteMixed');
    await vi.waitFor(async () => {
      expect(await db.folders.toCollection().primaryKeys()).toEqual([]);
      expect(await db.feeds.get('rootFeed')).toBeUndefined();
      expect((await db.feeds.toCollection().primaryKeys()).sort()).toEqual(['s1', 's2']);
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useAppStore.getState().replaceFeeds([]);
    useAppStore.getState().replaceFolders([]);
  }
});

it('restores progress on popup open and ignores a snapshot that arrives after completion', async () => {
  const { PopupApp } = await import('../src/pages/popup/PopupApp');
  const { broadcastRefreshProgress } = await import('../src/lib/events/broadcast');
  let reply;
  chrome.runtime.sendMessage.mockImplementation((message, callback) => {
    if (message.type === 'GET_REFRESH_PROGRESS') reply = callback;
  });
  const progress = { completed: 1, total: 3, failed: 0, newArticles: 0, done: false, currentFeedTitle: 'Running' };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<PopupApp />));
    await act(async () => reply({ progress }));
    expect(host.textContent).toContain('Running');
    await act(async () => root.render(<PopupApp key="reopened" />));
    await act(async () => broadcastRefreshProgress({ ...progress, currentFeedTitle: 'Live' }));
    await vi.waitFor(() => expect(host.textContent).toContain('Live'));
    await act(async () => broadcastRefreshProgress({ ...progress, done: true }));
    await vi.waitFor(() => expect(host.textContent).not.toContain('Live'));
    await act(async () => reply({ progress }));
    expect(host.textContent).not.toContain('Running');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('shows quick tips on the subscription icons without a second native title', async () => {
  const { Sidebar } = await import('../src/components/layout/Sidebar');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Sidebar />));
    const actions = ['filterRules', 'updateOverview', 'addFeed', 'addFolder'].map(key =>
      host.querySelector(`button[aria-label="sidebar.${key}"]`)
    );
    for (const button of actions) {
      expect(button).toBeTruthy();
      expect(button.hasAttribute('title')).toBe(false);
    }
    await act(async () => {
      actions[1].dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 170));
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('sidebar.updateOverview');
    await act(async () => actions[1].dispatchEvent(new MouseEvent('pointerout', { bubbles: true })));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => actions[3].focus());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('sidebar.addFolder');
    await act(async () => actions[3].blur());
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('filters recent updates by folder and failure, then opens the newest matching subscription', async () => {
  const { Sidebar } = await import('../src/components/layout/Sidebar');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const now = Date.now();
  const makeFeed = (id, url, title, status = 'success') => ({
    id, title, url, lastFetchStatus: status, lastFetchTime: now,
    folderId: id === 'other' ? undefined : 'dev', unreadCount: 0, updateInterval: 30,
  });
  const feeds = [
    makeFeed('older', 'https://example.test/rss/', 'Old', 'error'),
    makeFeed('other', 'https://example.test/news', 'News'),
    makeFeed('newer', 'https://example.test/rss', 'Current'),
  ];
  await db.folders.put({ id: 'dev', name: 'Engineering', order: 0, isExpanded: true });
  await db.feeds.bulkPut(feeds);
  await db.articles.bulkPut(feeds.map((feed, index) => ({
    id: feed.id, feedId: feed.id, pubDate: now - (2 - index) * 1000, title: feed.title, isRead: true,
  })));
  useAppStore.getState().replaceFeeds(feeds);
  const dialog = () => document.querySelector('[role="dialog"]');
  const items = () => [...dialog().querySelectorAll('li button')];
  try {
    await act(async () => root.render(<Sidebar />));
    const trigger = host.querySelector('[aria-label="sidebar.updateOverview"]');
    await act(async () => trigger.click());
    await vi.waitFor(() => expect(items()).toHaveLength(2));
    expect(items()[0].textContent).toContain('Current');
    expect(items()[0].textContent).toContain('×2');
    const input = dialog().querySelector('input[type="search"]');
    expect(document.activeElement).toBe(input);
    const search = async value => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await search('engineering');
    expect(items()).toHaveLength(1);
    await search('unknown');
    expect(dialog().textContent).toContain('feedUpdate.noResults');
    await search('');
    await act(async () => dialog().querySelector('button[aria-pressed]').click());
    expect(items()).toHaveLength(1);
    expect(items()[0].textContent).toContain('feedUpdate.statusError');
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    expect(document.activeElement).toBe(items()[0]);
    await act(async () => items()[0].click());
    expect(dialog()).toBeNull();
    expect(useAppStore.getState().uiState.selectedFeedId).toBe('newer');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await db.folders.delete('dev');
    useAppStore.getState().replaceFeeds([]);
    useAppStore.getState().setUIState({ selectedFeedId: undefined });
  }
});
