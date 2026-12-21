import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Star,
  ArrowUpDown,
  LayoutList,
  Rows3,
  LayoutGrid,
  CheckCheck,
  ExternalLink,
  MailOpen,
  Mail,
  Sparkles,
  Check,
  Inbox,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/store';
import {
  db,
  queryArticles,
  markScopeArticlesReadStatus,
  restoreArticlesReadStatus,
  markArticleAsRead as persistReadStatus,
  type ArticleQueryScope,
} from '@/lib/storage/db';
import type { Article, SortBy, ViewMode } from '@/types';
import type { ArticlePresentation } from '@/lib/ai/presentation';
import { getArticlePresentations } from '@/lib/ai/presentation';
import { prefetchArticleDocument } from '@/lib/content/article-document';
import {
  LruCache,
  cn,
  extractExcerpt,
  extractFirstImageUrl,
  formatRelativeTime,
} from '@/lib/utils';
import { updateUnreadBadge } from '@/lib/chrome/badge';
import {
  clearImageReferer,
  enableImageReferer,
  isImageRefererOriginVerified,
  markImageRefererOriginVerified,
  shouldUseArticleUrlAsReferer,
} from '@/lib/chrome/image-referer';
import { emitArticleUpdated, subscribeArticleUpdated } from '@/lib/events/articles';
import { subscribeAppCommand } from '@/lib/keyboard';
import { FeedIcon } from '@/components/ui/FeedIcon';
import { showToast } from '@/components/ui/Toast';

const PAGE_SIZE = 120;

interface ArticleListItem {
  id: string;
  feedId: string;
  title: string;
  link: string;
  author?: string;
  pubDate: number;
  isRead: boolean;
  isStarred: boolean;
  readAt?: number;
  starredAt?: number;
  summaryText?: string;
  tags: string[];
  excerpt: string;
  thumbnailUrl?: string;
}

const metaExtractCache = new LruCache<string, { excerpt: string; thumbnailUrl?: string }>(2000);

function projectArticle(article: Article): ArticleListItem {
  const rawHtml = article.description || article.content || '';
  const cacheKey = `${article.id}:${rawHtml.length}`;
  let cached = metaExtractCache.get(cacheKey);
  if (!cached) {
    cached = {
      excerpt: extractExcerpt(rawHtml, 160),
      thumbnailUrl: extractFirstImageUrl(rawHtml, article.link),
    };
    metaExtractCache.set(cacheKey, cached);
  }

  const mergedTags: string[] = [];
  if (article.tags?.length) mergedTags.push(...article.tags);
  if (article.summary?.tags?.length) {
    for (const tag of article.summary.tags) {
      if (!mergedTags.includes(tag)) mergedTags.push(tag);
    }
  }

  return {
    id: article.id,
    feedId: article.feedId,
    title: article.title,
    link: article.link,
    author: article.author,
    pubDate: article.pubDate,
    isRead: article.isRead,
    isStarred: article.isStarred,
    readAt: article.readAt,
    starredAt: article.starredAt,
    summaryText: article.summary?.text,
    tags: mergedTags,
    excerpt: article.summary?.text || cached.excerpt,
    thumbnailUrl: cached.thumbnailUrl,
  };
}

export const ArticleList: React.FC = () => {
  const { t } = useTranslation();
  const { uiState, setUIState, feeds, folders, updateFeedLocal, loadFeeds, settings } = useAppStore();
  const [items, setItems] = useState<ArticleListItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [bulkProcessing, setBulkProcessing] = useState(false);
  const [presentations, setPresentations] = useState<Map<string, ArticlePresentation>>(new Map());
  const [refreshVersion, setRefreshVersion] = useState(0);

  const virtuosoRef = useRef<VirtuosoHandle | null>(null);
  const loadSeqRef = useRef(0);
  const itemsRef = useRef<ArticleListItem[]>([]);
  itemsRef.current = items;

  const attemptedTitleTranslationsRef = useRef<Set<string>>(new Set());
  const titleTranslationInFlightRef = useRef(false);

  // Zero-reflow scroll-to-read state
  const highestStartIndexRef = useRef(0);
  const scrollReadQueueRef = useRef<Set<string>>(new Set());
  const scrollFlushTimerRef = useRef<number | null>(null);

  const feedMap = useMemo(() => {
    const map = new Map<string, { title: string; favicon?: string }>();
    for (const feed of feeds) {
      map.set(feed.id, { title: feed.title || feed.url, favicon: feed.favicon });
    }
    return map;
  }, [feeds]);

  const feedsRef = useRef(feeds);
  feedsRef.current = feeds;

  const feedIdentityKey = useMemo(
    () => feeds.map(feed => `${feed.id}:${feed.title || feed.url || ''}`).join('|'),
    [feeds]
  );

  const feedTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const feed of feedsRef.current) {
      map.set(feed.id, feed.title || feed.url);
    }
    return map;
  }, [feedIdentityKey]);

  const currentScope = useMemo<ArticleQueryScope>(
    () => ({
      feedId: uiState.selectedFeedId,
      folderId: uiState.selectedFolderId,
      filterBy: uiState.filterBy,
      sortBy: uiState.sortBy,
      searchQuery: uiState.searchQuery,
      feedTitleMap,
    }),
    [
      uiState.selectedFeedId,
      uiState.selectedFolderId,
      uiState.filterBy,
      uiState.sortBy,
      uiState.searchQuery,
      feedTitleMap,
    ]
  );

  const scopeHeaderTitle = useMemo(() => {
    if (uiState.selectedFeedId) {
      return feedMap.get(uiState.selectedFeedId)?.title || t('sidebar.feeds');
    }
    if (uiState.selectedFolderId) {
      return folders.find(f => f.id === uiState.selectedFolderId)?.name || t('sidebar.feeds');
    }
    if (uiState.filterBy === 'today') return t('sidebar.today');
    if (uiState.filterBy === 'unread') return t('sidebar.myUnread');
    if (uiState.filterBy === 'starred') return t('sidebar.myStarred');
    return t('sidebar.allItems');
  }, [uiState.selectedFeedId, uiState.selectedFolderId, uiState.filterBy, feedMap, folders, t]);

  const showFeedSource = !uiState.selectedFeedId;
  const showFeedIcons = settings?.showFeedIcons !== false;

  // Listen to background FEEDS_UPDATED & Sidebar reload requests
  useEffect(() => {
    const onMessage = (message: { type?: string }) => {
      if (message?.type === 'FEEDS_UPDATED') setRefreshVersion(v => v + 1);
    };
    const onReload = () => setRefreshVersion(v => v + 1);
    chrome.runtime?.onMessage?.addListener(onMessage);
    window.addEventListener('chrome-rss-reload-list', onReload);
    return () => {
      chrome.runtime?.onMessage?.removeListener(onMessage);
      window.removeEventListener('chrome-rss-reload-list', onReload);
    };
  }, []);

  const loadFirstPage = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    highestStartIndexRef.current = 0;
    setLoading(itemsRef.current.length === 0);

    try {
      const result = await queryArticles(currentScope, { offset: 0, limit: PAGE_SIZE });
      if (seq !== loadSeqRef.current) return;

      const projected = result.items.map(projectArticle);
      setItems(projected);
      setHasMore(result.hasMore);

      const selectedId = useAppStore.getState().uiState.selectedArticleId;
      if (selectedId && !projected.some(item => item.id === selectedId) && !result.hasMore) {
        const stillExists = await db.articles.get(selectedId);
        if (seq === loadSeqRef.current && !stillExists) {
          setUIState({ selectedArticleId: undefined });
        }
      }
    } catch (error) {
      console.error('Failed to load articles:', error);
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [currentScope, setUIState]);

  const loadNextPage = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    const seq = loadSeqRef.current;
    setLoadingMore(true);
    try {
      const result = await queryArticles(currentScope, {
        offset: itemsRef.current.length,
        limit: PAGE_SIZE,
      });
      if (seq !== loadSeqRef.current) return;
      const projected = result.items.map(projectArticle);
      setItems(prev => {
        const existing = new Set(prev.map(i => i.id));
        const next = projected.filter(i => !existing.has(i.id));
        return next.length ? [...prev, ...next] : prev;
      });
      setHasMore(result.hasMore);
    } catch (error) {
      console.error('Failed to load next article page:', error);
    } finally {
      if (seq === loadSeqRef.current) {
        setLoadingMore(false);
      }
    }
  }, [currentScope, hasMore, loadingMore]);

  useEffect(() => {
    void loadFirstPage();
  }, [loadFirstPage, feedIdentityKey, refreshVersion]);

  // Load AI presentations (translated titles & attention analysis) for visible page
  useEffect(() => {
    let cancelled = false;
    const ids = items.map(item => item.id);
    if (ids.length === 0) {
      setPresentations(new Map());
      return;
    }
    getArticlePresentations(ids)
      .then(result => {
        if (!cancelled) setPresentations(result);
      })
      .catch(error => console.error('Failed to load article AI presentation:', error));
    return () => {
      cancelled = true;
    };
  }, [items]);

  // Auto-translate English titles if enabled
  useEffect(() => {
    if (!settings?.aiAutoTranslateTitles || !settings.enableAI || items.length === 0) return;
    if (titleTranslationInFlightRef.current) return;
    const candidates = items
      .filter(
        article =>
          !presentations.get(article.id)?.title &&
          !attemptedTitleTranslationsRef.current.has(article.id) &&
          /[A-Za-z]{4}/.test(article.title) &&
          !/[㐀-鿿]/.test(article.title)
      )
      .slice(0, settings.aiTitleTranslationBatchLimit || 40)
      .map(article => ({ articleId: article.id, title: article.title }));
    if (candidates.length === 0) return;
    candidates.forEach(article => attemptedTitleTranslationsRef.current.add(article.articleId));
    titleTranslationInFlightRef.current = true;
    chrome.runtime
      ?.sendMessage?.({
        type: 'TRANSLATE_TITLES_AI',
        payload: {
          articles: candidates,
          targetLanguage: settings.translationTargetLanguage || 'zh-CN',
        },
      })
      ?.then(() => getArticlePresentations(itemsRef.current.map(article => article.id)))
      .then(setPresentations)
      .catch(error => console.error('Failed to auto-translate titles:', error))
      .finally(() => {
        titleTranslationInFlightRef.current = false;
      });
  }, [
    items,
    presentations,
    settings?.aiAutoTranslateTitles,
    settings?.enableAI,
    settings?.aiTitleTranslationBatchLimit,
    settings?.translationTargetLanguage,
  ]);

  // Idle prefetch next 2 articles whenever selectedArticleId changes for < 1ms next-article switch
  useEffect(() => {
    const selectedId = uiState.selectedArticleId;
    if (!selectedId || items.length === 0) return;
    const idx = items.findIndex(item => item.id === selectedId);
    if (idx === -1) return;
    const upcomingIds = items.slice(idx + 1, idx + 3).map(item => item.id);
    if (upcomingIds.length === 0) return;

    const run = () => {
      upcomingIds.forEach(id => void prefetchArticleDocument(id));
    };

    const idleWin = window as Window & {
      requestIdleCallback?: (cb: () => void) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof idleWin.requestIdleCallback === 'function') {
      const handle = idleWin.requestIdleCallback(run);
      return () => idleWin.cancelIdleCallback?.(handle);
    }
    const timer = globalThis.setTimeout(run, 120);
    return () => globalThis.clearTimeout(timer);
  }, [uiState.selectedArticleId, items]);

  // Sync incremental updates from ArticleReader or Scroll-to-Read
  useEffect(() => {
    return subscribeArticleUpdated(({ id, updates, source }) => {
      setItems(prev => {
        let affected = false;
        let next = prev.map(article => {
          if (article.id !== id) return article;
          affected = true;
          return {
            ...article,
            isRead: updates.isRead ?? article.isRead,
            isStarred: updates.isStarred ?? article.isStarred,
            readAt: updates.readAt ?? article.readAt,
            starredAt: updates.starredAt ?? article.starredAt,
            summaryText: updates.summary?.text ?? article.summaryText,
            excerpt: updates.summary?.text ?? article.excerpt,
            tags: updates.summary?.tags
              ? Array.from(new Set([...article.tags, ...updates.summary.tags]))
              : article.tags,
          };
        });

        if (!affected) {
          if (uiState.filterBy === 'starred' && updates.isStarred) {
            void loadFirstPage();
          }
          return prev;
        }

        if (uiState.filterBy === 'starred' && updates.isStarred === false) {
          next = next.filter(article => article.id !== id);
        }

        if (
          uiState.filterBy === 'unread' &&
          updates.isRead === true &&
          source === 'scroll' &&
          settings?.removeScrollReadInUnreadMode
        ) {
          next = next.filter(article => article.id !== id);
        }

        return next;
      });
    });
  }, [uiState.filterBy, settings?.removeScrollReadInUnreadMode, loadFirstPage]);

  // Flush batched scroll-to-read queue in ONE IndexedDB transaction + ONE badge update
  const flushScrollReadQueue = useCallback(async () => {
    const ids = Array.from(scrollReadQueueRef.current);
    scrollReadQueueRef.current.clear();
    if (ids.length === 0) return;

    try {
      const feedCounts = await restoreArticlesReadStatus(ids, true);
      feedCounts.forEach((count, feedId) => updateFeedLocal(feedId, { unreadCount: count }));
      await updateUnreadBadge();
    } catch (error) {
      console.error('Failed to batch mark scrolled articles read:', error);
    }
  }, [updateFeedLocal]);

  useEffect(() => {
    return () => {
      if (scrollFlushTimerRef.current !== null) {
        window.clearTimeout(scrollFlushTimerRef.current);
        void flushScrollReadQueue();
      }
    };
  }, [flushScrollReadQueue]);

  // Virtuoso rangeChanged drives zero-reflow scroll-to-read
  const handleRangeChanged = useCallback(
    ({ startIndex }: { startIndex: number; endIndex: number }) => {
      if (!settings?.markAsReadOnScroll) return;
      if (startIndex <= highestStartIndexRef.current) return;

      const list = itemsRef.current;
      const from = highestStartIndexRef.current;
      const to = Math.min(startIndex, list.length);
      highestStartIndexRef.current = to;

      const now = Date.now();
      let queuedAny = false;
      for (let i = from; i < to; i += 1) {
        const item = list[i];
        if (!item || item.isRead || scrollReadQueueRef.current.has(item.id)) continue;
        scrollReadQueueRef.current.add(item.id);
        queuedAny = true;
        emitArticleUpdated(item.id, { isRead: true, readAt: now }, { isRead: false }, 'scroll');
      }

      if (queuedAny) {
        if (scrollFlushTimerRef.current !== null) {
          window.clearTimeout(scrollFlushTimerRef.current);
        }
        scrollFlushTimerRef.current = window.setTimeout(() => {
          scrollFlushTimerRef.current = null;
          void flushScrollReadQueue();
        }, 250);
      }
    },
    [settings?.markAsReadOnScroll, flushScrollReadQueue]
  );

  const markSingleRead = useCallback(
    async (item: ArticleListItem) => {
      if (item.isRead) return;
      const result = await persistReadStatus(item.id, true);
      if (!result) return;
      updateFeedLocal(result.feedId, { unreadCount: result.unreadCount });
      emitArticleUpdated(item.id, { isRead: true, readAt: result.readAt }, { isRead: false }, 'click');
      await updateUnreadBadge();
    },
    [updateFeedLocal]
  );

  const handleSelectArticle = useCallback(
    (item: ArticleListItem) => {
      setUIState({ selectedArticleId: item.id });
      void markSingleRead(item);
    },
    [setUIState, markSingleRead]
  );

  const handleToggleRead = useCallback(
    async (item: ArticleListItem) => {
      const newIsRead = !item.isRead;
      try {
        const result = await persistReadStatus(item.id, newIsRead);
        if (!result) return;
        const updates = { isRead: newIsRead, readAt: result.readAt };
        updateFeedLocal(result.feedId, { unreadCount: result.unreadCount });

        setItems(prev => {
          let next = prev.map(entry => (entry.id === item.id ? { ...entry, ...updates } : entry));
          if (newIsRead && uiState.filterBy === 'unread') {
            next = next.filter(entry => entry.id !== item.id);
          }
          return next;
        });

        if (newIsRead && uiState.filterBy === 'unread' && uiState.selectedArticleId === item.id) {
          setUIState({ selectedArticleId: undefined });
        }

        emitArticleUpdated(item.id, updates, { isRead: item.isRead });
        await updateUnreadBadge();
      } catch (error) {
        console.error('Failed to toggle read status:', error);
      }
    },
    [uiState.filterBy, uiState.selectedArticleId, setUIState, updateFeedLocal]
  );

  const handleToggleStar = useCallback(
    async (item: ArticleListItem) => {
      const newStarred = !item.isStarred;
      const updates: Partial<Article> = {
        isStarred: newStarred,
        starredAt: newStarred ? Date.now() : undefined,
      };
      try {
        await db.articles.update(item.id, updates);
        setItems(prev => {
          let next = prev.map(entry => (entry.id === item.id ? { ...entry, ...updates } : entry));
          if (!newStarred && uiState.filterBy === 'starred') {
            next = next.filter(entry => entry.id !== item.id);
          }
          return next;
        });
        emitArticleUpdated(item.id, updates, { isStarred: item.isStarred });
        if (!newStarred && uiState.filterBy === 'starred' && uiState.selectedArticleId === item.id) {
          setUIState({ selectedArticleId: undefined });
        }
      } catch (error) {
        console.error('Failed to toggle star:', error);
      }
    },
    [uiState.filterBy, uiState.selectedArticleId, setUIState]
  );

  // DB-scope bulk mark read/unread with exact Undo Toast
  const handleBulkMark = useCallback(
    async (isRead: boolean) => {
      if (bulkProcessing || itemsRef.current.length === 0) return;
      setBulkProcessing(true);
      try {
        const timestamp = isRead ? Date.now() : undefined;
        const { changedIds, feedUnreadCounts } = await markScopeArticlesReadStatus(currentScope, isRead);
        await loadFirstPage();

        feedUnreadCounts.forEach((count, feedId) => {
          updateFeedLocal(feedId, { unreadCount: count });
        });
        await updateUnreadBadge();

        const selectedId = useAppStore.getState().uiState.selectedArticleId;
        if (selectedId && changedIds.includes(selectedId)) {
          emitArticleUpdated(selectedId, { isRead, readAt: timestamp }, { isRead: !isRead });
        }

        if (changedIds.length > 0) {
          showToast({
            title: isRead
              ? t('articleList.markedReadToast', { count: changedIds.length })
              : t('articleList.markedUnreadToast', { count: changedIds.length }),
            variant: 'success',
            action: {
              label: t('common.undo'),
              onClick: async () => {
                const restored = await restoreArticlesReadStatus(changedIds, !isRead);
                restored.forEach((count, feedId) => updateFeedLocal(feedId, { unreadCount: count }));
                await updateUnreadBadge();
                await loadFirstPage();
                showToast({ title: t('articleList.restoredToast') });
              },
            },
          });
        }
      } catch (error) {
        console.error('Failed to bulk update read status:', error);
        await loadFeeds();
      } finally {
        setBulkProcessing(false);
        if (uiState.filterBy === 'unread' && isRead) {
          setUIState({ selectedArticleId: undefined });
        }
      }
    },
    [bulkProcessing, currentScope, loadFirstPage, loadFeeds, setUIState, t, uiState.filterBy, updateFeedLocal]
  );

  // Keyboard navigation commands (j/k/↓/↑, mark-all-read)
  useEffect(() => {
    return subscribeAppCommand(command => {
      if (command === 'mark-all-read') {
        void handleBulkMark(true);
        return;
      }
      if (command !== 'next-article' && command !== 'prev-article') return;
      const list = itemsRef.current;
      if (list.length === 0) return;

      const selectedId = useAppStore.getState().uiState.selectedArticleId;
      const currentIdx = selectedId ? list.findIndex(item => item.id === selectedId) : -1;
      const nextIdx =
        command === 'next-article'
          ? currentIdx < list.length - 1
            ? currentIdx + 1
            : list.length - 1
          : currentIdx > 0
            ? currentIdx - 1
            : 0;

      const target = list[nextIdx];
      if (!target) return;
      handleSelectArticle(target);
      virtuosoRef.current?.scrollToIndex({ index: nextIdx, align: 'center', behavior: 'smooth' });
    });
  }, [handleBulkMark, handleSelectArticle]);

  const sortOptions: { value: SortBy; label: string }[] = [
    { value: 'date-desc', label: t('articleList.sortDateDesc') },
    { value: 'date-asc', label: t('articleList.sortDateAsc') },
    { value: 'title', label: t('articleList.sortTitle') },
    { value: 'feed', label: t('articleList.sortFeed') },
  ];

  const viewOptions: { value: ViewMode; label: string; icon: React.ReactNode }[] = [
    { value: 'list', label: t('articleList.viewList'), icon: <LayoutList className="h-3.5 w-3.5" /> },
    { value: 'compact', label: t('articleList.viewCompact'), icon: <Rows3 className="h-3.5 w-3.5" /> },
    { value: 'card', label: t('articleList.viewCard'), icon: <LayoutGrid className="h-3.5 w-3.5" /> },
  ];

  const openLinksInNewTab = settings?.openLinksInNewTab !== false;

  return (
    <div className="h-full flex flex-col bg-surface-list">
      {/* Persistent Editorial Header — NEVER unmounted on loading or empty state */}
      <div className="flex-shrink-0 border-b border-hairline bg-surface-list/95 px-3 py-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2">
            <h2 className="truncate text-sm font-semibold text-ink-primary">{scopeHeaderTitle}</h2>
            <span className="tabular-nums text-[11px] font-medium text-ink-muted">
              {items.length}{hasMore ? '+' : ''}
            </span>
          </div>

          <div className="flex items-center gap-1 flex-shrink-0">
            <button
              type="button"
              disabled={bulkProcessing || items.length === 0}
              onClick={() => void handleBulkMark(true)}
              title={t('articleList.markAllRead')}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary disabled:opacity-40"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t('articleList.markAllRead')}</span>
            </button>

            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  aria-label="Sort articles"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink-primary"
                >
                  <ArrowUpDown className="h-3.5 w-3.5" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={4}
                  className="z-50 min-w-[148px] rounded-xl border border-hairline-strong bg-surface-elevated p-1 shadow-xl"
                >
                  {sortOptions.map(opt => (
                    <DropdownMenu.Item
                      key={opt.value}
                      onSelect={() => setUIState({ sortBy: opt.value })}
                      className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-ink-primary outline-none hover:bg-surface-hover"
                    >
                      <span>{opt.label}</span>
                      {uiState.sortBy === opt.value && (
                        <Check className="h-3.5 w-3.5 text-editorial-accent" />
                      )}
                    </DropdownMenu.Item>
                  ))}
                  <DropdownMenu.Separator className="my-1 h-px bg-hairline" />
                  <DropdownMenu.Item
                    disabled={bulkProcessing || items.length === 0}
                    onSelect={() => void handleBulkMark(false)}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-ink-secondary outline-none hover:bg-surface-hover hover:text-ink-primary disabled:opacity-40"
                  >
                    <Mail className="h-3.5 w-3.5" />
                    <span>{t('articleList.markAllUnread')}</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center rounded-lg bg-surface-rail p-0.5 border border-hairline">
            {(['all', 'unread', 'starred'] as const).map(filter => {
              const active = uiState.filterBy === filter;
              return (
                <button
                  key={filter}
                  type="button"
                  onClick={() => setUIState({ filterBy: filter })}
                  className={cn(
                    'rounded-md px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                    active
                      ? 'bg-surface-elevated text-ink-primary shadow-xs'
                      : 'text-ink-muted hover:text-ink-primary'
                  )}
                >
                  {t(`articleList.filter${filter.charAt(0).toUpperCase() + filter.slice(1)}`)}
                </button>
              );
            })}
          </div>

          <div className="inline-flex items-center rounded-lg bg-surface-rail p-0.5 border border-hairline">
            {viewOptions.map(opt => {
              const active = uiState.viewMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  title={opt.label}
                  aria-label={opt.label}
                  onClick={() => setUIState({ viewMode: opt.value })}
                  className={cn(
                    'rounded-md p-1 transition-colors',
                    active
                      ? 'bg-surface-elevated text-editorial-accent shadow-xs'
                      : 'text-ink-muted hover:text-ink-primary'
                  )}
                >
                  {opt.icon}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* List Body */}
      <div className="flex-1 min-h-0">
        {loading ? (
          <div className="p-3 space-y-3" aria-busy="true">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="space-y-2 border-b border-hairline pb-3">
                <div className="h-3 w-28 rounded skeleton-shimmer" />
                <div className="h-4 w-5/6 rounded skeleton-shimmer" />
                <div className="h-3 w-full rounded skeleton-shimmer" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center px-6 text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-surface-rail text-ink-muted">
              {uiState.filterBy === 'starred' ? (
                <Star className="h-5 w-5" />
              ) : (
                <Inbox className="h-5 w-5" />
              )}
            </div>
            <p className="text-sm font-medium text-ink-primary">
              {uiState.searchQuery.trim()
                ? t('articleList.noSearchMatch', { query: uiState.searchQuery.trim() })
                : uiState.filterBy === 'unread'
                  ? t('articleList.allCaughtUp')
                  : uiState.filterBy === 'starred'
                    ? t('articleList.noStarred')
                    : t('articleList.noArticles')}
            </p>
            <p className="mt-1 max-w-[240px] text-xs text-ink-muted">
              {uiState.searchQuery.trim()
                ? t('articleList.noArticles')
                : uiState.filterBy === 'unread'
                  ? t('articleList.allCaughtUpHint')
                  : uiState.filterBy === 'starred'
                    ? t('articleList.noStarredHint')
                    : ''}
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {uiState.searchQuery.trim() ? (
                <button
                  type="button"
                  onClick={() => setUIState({ searchQuery: '' })}
                  className="rounded-lg border border-hairline-strong bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover"
                >
                  {t('articleList.clearSearch')}
                </button>
              ) : uiState.filterBy !== 'all' ? (
                <button
                  type="button"
                  onClick={() => setUIState({ filterBy: 'all' })}
                  className="rounded-lg border border-hairline-strong bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover"
                >
                  {t('articleList.showAllArticles')}
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <Virtuoso
            ref={virtuosoRef}
            style={{ height: '100%' }}
            className="editorial-scroll"
            data={items}
            increaseViewportBy={{ top: 300, bottom: 400 }}
            rangeChanged={handleRangeChanged}
            endReached={() => {
              if (hasMore && !loadingMore) void loadNextPage();
            }}
            components={{
              Footer: () =>
                hasMore ? (
                  <div className="py-4 text-center">
                    <button
                      type="button"
                      disabled={loadingMore}
                      onClick={() => void loadNextPage()}
                      className="rounded-lg border border-hairline-strong bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink-primary disabled:opacity-50"
                    >
                      {loadingMore ? t('articleList.loadingMore') : t('articleList.loadMore')}
                    </button>
                  </div>
                ) : null,
            }}
            itemContent={(_index, article) => {
              const feedInfo = feedMap.get(article.feedId);
              return (
                <ArticleItem
                  key={article.id}
                  article={article}
                  isSelected={uiState.selectedArticleId === article.id}
                  viewMode={uiState.viewMode}
                  feedTitle={showFeedSource ? feedInfo?.title : undefined}
                  feedFavicon={showFeedSource && showFeedIcons ? feedInfo?.favicon : undefined}
                  showFeedIcon={showFeedSource && showFeedIcons}
                  titleLines={settings?.articleTitleLines ?? 2}
                  excerptLines={settings?.articleExcerptLines ?? 2}
                  openLinksInNewTab={openLinksInNewTab}
                  presentation={presentations.get(article.id)}
                  onSelect={handleSelectArticle}
                  onToggleStar={handleToggleStar}
                  onToggleRead={handleToggleRead}
                  markReadLabel={t('articleList.markRead')}
                  markUnreadLabel={t('articleList.markUnread')}
                />
              );
            }}
          />
        )}
      </div>
    </div>
  );
};

interface ArticleItemProps {
  article: ArticleListItem;
  isSelected: boolean;
  viewMode: ViewMode;
  feedTitle?: string;
  feedFavicon?: string;
  showFeedIcon: boolean;
  titleLines: 1 | 2 | 3;
  excerptLines: 1 | 2 | 3;
  openLinksInNewTab: boolean;
  presentation?: ArticlePresentation;
  onSelect: (article: ArticleListItem) => void;
  onToggleStar: (article: ArticleListItem) => void;
  onToggleRead: (article: ArticleListItem) => void;
  markReadLabel: string;
  markUnreadLabel: string;
}

const ArticleItem: React.FC<ArticleItemProps> = React.memo(
  ({
    article,
    isSelected,
    viewMode,
    feedTitle,
    feedFavicon,
    showFeedIcon,
    titleLines,
    excerptLines,
    openLinksInNewTab,
    presentation,
    onSelect,
    onToggleStar,
    onToggleRead,
    markReadLabel,
    markUnreadLabel,
  }) => {
    const [thumbState, setThumbState] = useState<'idle' | 'retried' | 'failed'>('idle');
    const [thumbRetryNonce, setThumbRetryNonce] = useState(0);
    const activeThumbUrlRef = useRef<string | undefined>(article.thumbnailUrl);

    useEffect(() => {
      activeThumbUrlRef.current = article.thumbnailUrl;
      setThumbState('idle');
      setThumbRetryNonce(0);
    }, [article.thumbnailUrl]);

    const displayTitle = presentation?.title?.translatedTitle || article.title;
    const titleClass =
      titleLines === 1 ? 'truncate' : titleLines === 2 ? 'line-clamp-2' : 'line-clamp-3';
    const excerptClass =
      excerptLines === 1 ? 'line-clamp-1' : excerptLines === 2 ? 'line-clamp-2' : 'line-clamp-3';

    const handleStar = (e: React.MouseEvent) => {
      e.stopPropagation();
      onToggleStar(article);
    };

    const handleRead = (e: React.MouseEvent) => {
      e.stopPropagation();
      onToggleRead(article);
    };

    const handleOpenExternal = (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!article.link) return;
      if (openLinksInNewTab) {
        window.open(article.link, '_blank', 'noopener,noreferrer');
      } else {
        window.location.href = article.link;
      }
    };

    if (viewMode === 'compact') {
      return (
        <div
          onClick={() => onSelect(article)}
          className={cn(
            'group flex items-center gap-2 border-b border-hairline px-3 py-2 cursor-pointer transition-colors',
            isSelected
              ? 'bg-editorial-accent-soft'
              : 'hover:bg-surface-hover/70'
          )}
        >
          <span
            className={cn(
              'h-1.5 w-1.5 flex-shrink-0 rounded-full transition-opacity',
              article.isRead ? 'opacity-0' : 'bg-editorial-accent'
            )}
          />
          {showFeedIcon && feedTitle && (
            <FeedIcon favicon={feedFavicon} title={feedTitle} size="xs" />
          )}
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-[13px]',
              article.isRead ? 'text-ink-secondary font-normal' : 'text-ink-primary font-medium'
            )}
            title={presentation?.title?.originalTitle || article.title}
          >
            {displayTitle}
          </span>
          <span className="tabular-nums flex-shrink-0 text-[11px] text-ink-muted group-hover:hidden">
            {formatRelativeTime(article.pubDate)}
          </span>
          <div className="hidden group-hover:flex items-center gap-0.5 flex-shrink-0">
            <button
              type="button"
              onClick={handleStar}
              className="rounded p-1 text-ink-muted hover:bg-surface-elevated hover:text-amber-500"
            >
              <Star
                className={cn('h-3.5 w-3.5', article.isStarred && 'fill-amber-500 text-amber-500')}
              />
            </button>
            <button
              type="button"
              onClick={handleRead}
              title={article.isRead ? markUnreadLabel : markReadLabel}
              className="rounded p-1 text-ink-muted hover:bg-surface-elevated hover:text-ink-primary"
            >
              {article.isRead ? <Mail className="h-3.5 w-3.5" /> : <MailOpen className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
      );
    }

    if (viewMode === 'card') {
      return (
        <div className="px-2.5 py-1.5">
          <div
            onClick={() => onSelect(article)}
            className={cn(
              'group overflow-hidden rounded-xl border cursor-pointer transition-all',
              isSelected
                ? 'border-editorial-accent/50 bg-editorial-accent-soft/60 shadow-sm'
                : 'border-hairline bg-surface-elevated hover:border-hairline-strong hover:shadow-sm'
            )}
          >
            {article.thumbnailUrl && thumbState !== 'failed' && (
              <div className="aspect-[16/9] w-full overflow-hidden bg-surface-rail">
                <img
                  key={`${article.thumbnailUrl}-${thumbRetryNonce}`}
                  src={article.thumbnailUrl}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onLoad={() => {
                    if (thumbState === 'retried' && article.thumbnailUrl) {
                      markImageRefererOriginVerified(article.thumbnailUrl);
                    }
                  }}
                  onError={() => {
                    const thumbUrl = article.thumbnailUrl;
                    if (!thumbUrl) {
                      setThumbState('failed');
                      return;
                    }
                    if (
                      thumbState === 'idle' &&
                      article.link &&
                      shouldUseArticleUrlAsReferer(thumbUrl, article.link)
                    ) {
                      setThumbState('retried');
                      void enableImageReferer(thumbUrl, article.link)
                        .then(() => {
                          if (activeThumbUrlRef.current !== thumbUrl) return;
                          setThumbRetryNonce(n => n + 1);
                        })
                        .catch(() => {
                          if (activeThumbUrlRef.current !== thumbUrl) return;
                          setThumbState('failed');
                        });
                      return;
                    }
                    if (thumbState === 'retried' && !isImageRefererOriginVerified(thumbUrl)) {
                      void clearImageReferer(thumbUrl).catch(() => {});
                    }
                    setThumbState('failed');
                  }}
                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                />
              </div>
            )}
            <div className="p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                <div className="min-w-0 flex items-center gap-1.5">
                  {!article.isRead && (
                    <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-editorial-accent" />
                  )}
                  {showFeedIcon && feedTitle && (
                    <FeedIcon favicon={feedFavicon} title={feedTitle} size="xs" />
                  )}
                  {feedTitle && <span className="truncate font-medium text-ink-secondary">{feedTitle}</span>}
                </div>
                <span className="tabular-nums flex-shrink-0">{formatRelativeTime(article.pubDate)}</span>
              </div>

              <h3
                className={cn(
                  'text-[14px] leading-snug',
                  titleClass,
                  article.isRead ? 'text-ink-secondary font-normal' : 'text-ink-primary font-semibold'
                )}
                title={presentation?.title?.originalTitle}
              >
                {displayTitle}
              </h3>

              {article.excerpt && (
                <p className={cn('text-xs leading-relaxed text-ink-muted', excerptClass)}>
                  {article.excerpt}
                </p>
              )}

              <div className="flex items-center justify-between pt-1">
                <div className="flex flex-wrap gap-1 min-w-0">
                  {article.summaryText && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-editorial-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-editorial-accent">
                      <Sparkles className="h-2.5 w-2.5" /> AI
                    </span>
                  )}
                  {article.tags.slice(0, 3).map(tag => (
                    <span
                      key={tag}
                      className="rounded-full bg-surface-rail px-2 py-0.5 text-[10px] text-ink-muted"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
                <div className="flex items-center gap-0.5 flex-shrink-0">
                  <button
                    type="button"
                    onClick={handleStar}
                    className="rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-amber-500"
                  >
                    <Star
                      className={cn(
                        'h-3.5 w-3.5',
                        article.isStarred && 'fill-amber-500 text-amber-500'
                      )}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={handleRead}
                    title={article.isRead ? markUnreadLabel : markReadLabel}
                    className="rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
                  >
                    {article.isRead ? <Mail className="h-3.5 w-3.5" /> : <MailOpen className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      );
    }

    // Default Editorial List View
    const hasTopMeta = Boolean(feedTitle || article.author);
    const hasTagsOrAi = Boolean(article.summaryText || article.tags.length > 0);
    const showFooterRow = !hasTopMeta || hasTagsOrAi;

    const quickActions = (
      <div className="hidden group-hover:flex group-focus-within:flex items-center gap-0.5 flex-shrink-0">
        <button
          type="button"
          onClick={handleStar}
          aria-label="Star"
          className="rounded p-0.5 text-ink-muted hover:bg-surface-elevated hover:text-amber-500"
        >
          <Star
            className={cn(
              'h-3.5 w-3.5',
              article.isStarred && 'fill-amber-500 text-amber-500'
            )}
          />
        </button>
        <button
          type="button"
          onClick={handleRead}
          title={article.isRead ? markUnreadLabel : markReadLabel}
          className="rounded p-0.5 text-ink-muted hover:bg-surface-elevated hover:text-ink-primary"
        >
          {article.isRead ? (
            <Mail className="h-3.5 w-3.5" />
          ) : (
            <MailOpen className="h-3.5 w-3.5" />
          )}
        </button>
        {article.link && (
          <button
            type="button"
            onClick={handleOpenExternal}
            aria-label="Open original"
            className="rounded p-0.5 text-ink-muted hover:bg-surface-elevated hover:text-ink-primary"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    );

    return (
      <div
        onClick={() => onSelect(article)}
        className={cn(
          'group relative border-b border-hairline px-3.5 py-3 cursor-pointer transition-colors',
          isSelected
            ? 'bg-editorial-accent-soft/80'
            : 'hover:bg-surface-hover/65'
        )}
      >
        {isSelected && (
          <span
            aria-hidden="true"
            className="absolute bottom-2 left-0 top-2 w-[3px] rounded-r-full bg-editorial-accent"
          />
        )}

        <div className="flex items-start gap-2.5">
          <div className="mt-1.5 flex-shrink-0">
            <span
              className={cn(
                'block h-1.5 w-1.5 rounded-full transition-opacity',
                article.isRead ? 'opacity-0' : 'bg-editorial-accent'
              )}
            />
          </div>

          <div className="min-w-0 flex-1">
            {hasTopMeta && (
              <div className="mb-1 flex min-h-[18px] items-center justify-between gap-2 text-[11px] text-ink-muted">
                <div className="min-w-0 flex items-center gap-1.5">
                  {showFeedIcon && feedTitle && (
                    <FeedIcon favicon={feedFavicon} title={feedTitle} size="xs" />
                  )}
                  <span className="truncate font-medium text-ink-secondary">
                    {feedTitle || article.author}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 flex-shrink-0 group-hover:hidden group-focus-within:hidden">
                  {article.isStarred && (
                    <Star className="h-3 w-3 fill-amber-500 text-amber-500" />
                  )}
                  <span className="tabular-nums">
                    {formatRelativeTime(article.pubDate)}
                  </span>
                </div>
                {quickActions}
              </div>
            )}

            <h3
              className={cn(
                'text-[13.5px] leading-snug',
                titleClass,
                article.isRead
                  ? 'text-ink-secondary font-normal'
                  : 'text-ink-primary font-semibold'
              )}
              title={presentation?.title?.originalTitle}
            >
              {displayTitle}
            </h3>

            {article.excerpt && (
              <p className={cn('mt-1 text-xs leading-relaxed text-ink-muted', excerptClass)}>
                {article.excerpt}
              </p>
            )}

            {showFooterRow && (
              <div className="mt-1.5 flex min-h-[18px] items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1 min-w-0">
                  {!hasTopMeta && (
                    <span className="tabular-nums text-[11px] text-ink-muted">
                      {formatRelativeTime(article.pubDate)}
                    </span>
                  )}
                  {article.summaryText && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-editorial-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-editorial-accent">
                      <Sparkles className="h-2.5 w-2.5" /> AI
                    </span>
                  )}
                  {article.tags.slice(0, 3).map(tag => (
                    <span
                      key={tag}
                      className="rounded-full bg-surface-rail px-2 py-0.5 text-[10px] text-ink-muted"
                    >
                      {tag}
                    </span>
                  ))}
                </div>

                {!hasTopMeta && (
                  <>
                    {article.isStarred && (
                      <div className="flex items-center flex-shrink-0 group-hover:hidden group-focus-within:hidden">
                        <Star className="h-3 w-3 fill-amber-500 text-amber-500" />
                      </div>
                    )}
                    {quickActions}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
);

ArticleItem.displayName = 'ArticleItem';
