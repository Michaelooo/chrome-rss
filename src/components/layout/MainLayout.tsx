import React, { useEffect, useRef, useCallback, useState } from 'react';
import { useTheme } from '@/lib/use-theme';
import { useAppStore } from '@/store';
import { reconcileUnreadCountsOnce } from '@/lib/storage/db';
import { subscribeRefreshProgress } from '@/lib/events/broadcast';
import {
  dispatchAppCommand,
  hasOpenDialog,
  isEditableTarget,
  subscribeAppCommand,
} from '@/lib/keyboard';
import { ToastProvider } from '@/components/ui/Toast';
import { Sidebar } from './Sidebar';
import { ArticleList } from './ArticleList';
import { ArticleReader } from './ArticleReader';
import { DigestView } from './DigestView';
import { Toolbar } from './Toolbar';
import { CommandPalette } from './CommandPalette';
import { ShortcutsDialog } from './ShortcutsDialog';
import i18n, { setStoredLanguage } from '@/lib/i18n';

const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 420;
const SIDEBAR_DEFAULT = 260;
const ARTICLE_LIST_MIN = 280;
const ARTICLE_LIST_MAX = 640;
const ARTICLE_LIST_DEFAULT = 380;

export const MainLayout: React.FC = () => {
  useTheme();
  const {
    loadFeeds,
    loadFolders,
    loadSettings,
    uiState,
    settings,
    setUIState,
    setRefreshProgress,
  } = useAppStore();

  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef<{
    type: 'sidebar' | 'articleList';
    startX: number;
    startWidth: number;
    latestWidth: number;
  } | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    void loadFeeds();
    void loadFolders();
    void loadSettings();
    void reconcileUnreadCountsOnce().then(reconciled => {
      if (reconciled) void loadFeeds();
    });
    chrome.runtime?.sendMessage?.({ type: 'ENSURE_DAILY_DIGEST' }, () => {
      void chrome.runtime?.lastError;
    });
  }, [loadFeeds, loadFolders, loadSettings]);

  // 设置页在另一个标签页里修改 TEST 实验室开关后，切回阅读器时立即生效
  useEffect(() => {
    const reloadSettings = () => {
      if (document.visibilityState === 'visible') {
        void loadSettings();
      }
    };
    window.addEventListener('focus', reloadSettings);
    document.addEventListener('visibilitychange', reloadSettings);
    return () => {
      window.removeEventListener('focus', reloadSettings);
      document.removeEventListener('visibilitychange', reloadSettings);
    };
  }, [loadSettings]);

  // Parse #article=<id> and #view=(digest|starred|unread|today) deep-links from Popup
  useEffect(() => {
    const syncHashArticle = () => {
      const hash = window.location.hash;
      const articleMatch = /^#article=([^&]+)/.exec(hash);
      if (articleMatch?.[1]) {
        const articleId = decodeURIComponent(articleMatch[1]);
        setUIState({
          selectedArticleId: articleId,
          specialView: undefined,
          filterBy: 'all',
        });
        return;
      }

      const viewMatch = /^#view=(digest|starred|unread|today)(?:&|$)/.exec(hash);
      if (viewMatch?.[1]) {
        const view = viewMatch[1] as 'digest' | 'starred' | 'unread' | 'today';
        if (view === 'digest') {
          setUIState({
            specialView: 'digest',
            selectedArticleId: undefined,
          });
        } else {
          setUIState({
            specialView: undefined,
            filterBy: view,
            selectedFeedId: undefined,
            selectedFolderId: undefined,
          });
        }
      }
    };
    syncHashArticle();
    window.addEventListener('hashchange', syncHashArticle);
    return () => window.removeEventListener('hashchange', syncHashArticle);
  }, [setUIState]);

  // Reload feeds when background service worker reports new articles
  useEffect(() => {
    const listener = (message: { type?: string }) => {
      if (message?.type === 'FEEDS_UPDATED') {
        void loadFeeds();
      }
    };
    chrome.runtime?.onMessage?.addListener(listener);
    return () => {
      chrome.runtime?.onMessage?.removeListener(listener);
    };
  }, [loadFeeds]);

  // Subscribe to BroadcastChannel refresh progress events
  useEffect(() => {
    let clearTimer: number | undefined;
    const unsubscribe = subscribeRefreshProgress(event => {
      if (clearTimer) window.clearTimeout(clearTimer);
      setRefreshProgress(event);
      if (event.done) {
        clearTimer = window.setTimeout(() => {
          setRefreshProgress(null);
        }, 2000);
      }
    });
    return () => {
      if (clearTimer) window.clearTimeout(clearTimer);
      unsubscribe();
    };
  }, [setRefreshProgress]);

  // Subscribe to open-command-palette / open-shortcuts commands
  useEffect(() => {
    return subscribeAppCommand(command => {
      if (command === 'open-command-palette') {
        setShowCommandPalette(prev => !prev);
      } else if (command === 'open-shortcuts') {
        setShowShortcuts(prev => !prev);
      } else if (command === 'toggle-zen') {
        const current = useAppStore.getState().uiState.zenMode;
        setUIState({ zenMode: !current });
      }
    });
  }, [setUIState]);

  // Global keyboard shortcuts respecting settings.enableKeyboardShortcuts & input focus
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const enabled = settings?.enableKeyboardShortcuts !== false;
      const isCmdK = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';

      if (isCmdK) {
        event.preventDefault();
        setShowCommandPalette(prev => !prev);
        return;
      }

      if (!enabled) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      if (hasOpenDialog()) return;

      switch (event.key) {
        case 'j':
        case 'ArrowDown':
          event.preventDefault();
          dispatchAppCommand('next-article');
          break;
        case 'k':
        case 'ArrowUp':
          event.preventDefault();
          dispatchAppCommand('prev-article');
          break;
        case 'm':
          event.preventDefault();
          dispatchAppCommand('toggle-read');
          break;
        case 's':
          event.preventDefault();
          dispatchAppCommand('toggle-star');
          break;
        case 'v':
        case 'o':
          event.preventDefault();
          dispatchAppCommand('open-original');
          break;
        case 'f':
          event.preventDefault();
          dispatchAppCommand('fetch-full');
          break;
        case 't':
          event.preventDefault();
          dispatchAppCommand('toggle-translate');
          break;
        case 'a':
          event.preventDefault();
          dispatchAppCommand('summarize');
          break;
        case 'r':
          event.preventDefault();
          dispatchAppCommand('refresh-all');
          break;
        case '/':
          event.preventDefault();
          dispatchAppCommand('focus-search');
          break;
        case 'z':
        case '\\':
          event.preventDefault();
          dispatchAppCommand('toggle-zen');
          break;
        case '1':
          event.preventDefault();
          setUIState({ filterBy: 'all', specialView: undefined });
          break;
        case '2':
          event.preventDefault();
          setUIState({ filterBy: 'unread', specialView: undefined });
          break;
        case '3':
          event.preventDefault();
          setUIState({ filterBy: 'starred', specialView: undefined });
          break;
        case '?':
          event.preventDefault();
          setShowShortcuts(prev => !prev);
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settings?.enableKeyboardShortcuts, setUIState]);

  // Sync i18n to persisted language preference
  useEffect(() => {
    if (settings?.language && settings.language !== i18n.language) {
      i18n.changeLanguage(settings.language);
      setStoredLanguage(settings.language);
    }
  }, [settings?.language]);

  const articleListWidth = Math.max(ARTICLE_LIST_MIN, Math.min(ARTICLE_LIST_MAX, uiState.articleListWidth || ARTICLE_LIST_DEFAULT));
  const sidebarWidth = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, uiState.sidebarWidth || SIDEBAR_DEFAULT));

  // Sync CSS custom properties whenever committed store widths change
  useEffect(() => {
    if (!shellRef.current) return;
    shellRef.current.style.setProperty('--sidebar-width', `${sidebarWidth}px`);
    shellRef.current.style.setProperty('--article-list-width', `${articleListWidth}px`);
  }, [sidebarWidth, articleListWidth]);

  // 120fps CSS-variable drag resize (zero React re-renders or localStorage writes during pointer move)
  const onPointerMove = useCallback((e: PointerEvent) => {
    const drag = draggingRef.current;
    if (!drag || !shellRef.current) return;
    const delta = e.clientX - drag.startX;
    const nextWidth =
      drag.type === 'sidebar'
        ? Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, drag.startWidth + delta))
        : Math.min(ARTICLE_LIST_MAX, Math.max(ARTICLE_LIST_MIN, drag.startWidth + delta));
    drag.latestWidth = nextWidth;

    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        if (!shellRef.current || !draggingRef.current) return;
        const prop = draggingRef.current.type === 'sidebar' ? '--sidebar-width' : '--article-list-width';
        shellRef.current.style.setProperty(prop, `${draggingRef.current.latestWidth}px`);
      });
    }
  }, []);

  const onPointerUp = useCallback(() => {
    const drag = draggingRef.current;
    if (!drag) return;
    draggingRef.current = null;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    if (drag.type === 'sidebar') {
      setUIState({ sidebarWidth: drag.latestWidth });
    } else {
      setUIState({ articleListWidth: drag.latestWidth });
    }
  }, [setUIState]);

  const startDrag = useCallback((type: 'sidebar' | 'articleList', startX: number, startWidth: number) => {
    draggingRef.current = { type, startX, startWidth, latestWidth: startWidth };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);

  useEffect(() => {
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [onPointerMove, onPointerUp]);

  const isZen = Boolean(uiState.zenMode);
  const showSidebar = !isZen && !uiState.sidebarCollapsed;
  const showArticleList = !isZen && uiState.specialView !== 'digest';

  return (
    <ToastProvider>
      <div
        ref={shellRef}
        className="h-screen flex flex-col bg-surface-paper text-ink-primary overflow-hidden"
        style={
          {
            '--sidebar-width': `${sidebarWidth}px`,
            '--article-list-width': `${articleListWidth}px`,
          } as React.CSSProperties
        }
      >
        {!isZen && <Toolbar />}

        <div className="flex-1 flex overflow-hidden min-h-0">
          {showSidebar && (
            <aside
              className="pane-isolated flex-shrink-0 bg-surface-rail border-r border-hairline"
              style={{ width: 'var(--sidebar-width)' }}
            >
              <Sidebar />
            </aside>
          )}

          {uiState.specialView === 'digest' && !isZen ? (
            <main className="pane-isolated flex-1 bg-surface-paper min-w-0">
              <DigestView />
            </main>
          ) : (
            <>
              {showSidebar && (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize sidebar"
                  onDoubleClick={() => setUIState({ sidebarWidth: SIDEBAR_DEFAULT })}
                  onPointerDown={e => {
                    e.preventDefault();
                    startDrag('sidebar', e.clientX, sidebarWidth);
                  }}
                  className="group relative -mx-[3px] z-10 w-[7px] flex-shrink-0 cursor-col-resize select-none"
                >
                  <div className="mx-auto h-full w-[1px] bg-transparent transition-colors group-hover:bg-editorial-accent/60 group-active:bg-editorial-accent" />
                </div>
              )}

              {showArticleList && (
                <>
                  <section
                    className="pane-isolated flex-shrink-0 bg-surface-list border-r border-hairline"
                    style={{ width: 'var(--article-list-width)' }}
                  >
                    <ArticleList />
                  </section>

                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize article list"
                    onDoubleClick={() => setUIState({ articleListWidth: ARTICLE_LIST_DEFAULT })}
                    onPointerDown={e => {
                      e.preventDefault();
                      startDrag('articleList', e.clientX, articleListWidth);
                    }}
                    className="group relative -mx-[3px] z-10 w-[7px] flex-shrink-0 cursor-col-resize select-none"
                  >
                    <div className="mx-auto h-full w-[1px] bg-transparent transition-colors group-hover:bg-editorial-accent/60 group-active:bg-editorial-accent" />
                  </div>
                </>
              )}

              <main className="pane-isolated flex-1 bg-surface-paper min-w-0">
                <ArticleReader />
              </main>
            </>
          )}
        </div>

        <CommandPalette open={showCommandPalette} onOpenChange={setShowCommandPalette} />
        <ShortcutsDialog open={showShortcuts} onOpenChange={setShowShortcuts} />
      </div>
    </ToastProvider>
  );
};
