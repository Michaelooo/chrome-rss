import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Rss,
  Settings,
  ExternalLink,
  RefreshCw,
  Check,
  BookOpen,
  Plus,
  Search,
  X,
  Star,
  Eye,
  ChevronUp,
  Sparkles,
  Newspaper,
  CheckCheck,
  AlertTriangle,
  ArrowRight,
  Undo2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/lib/use-theme';
import { Button } from '@/components/ui/Button';
import { FeedIcon } from '@/components/ui/FeedIcon';
import {
  db,
  getRecentUnreadArticles,
  queryArticles,
  markArticleAsRead,
  bulkUpdateArticlesReadStatus,
  restoreArticlesReadStatus,
  getDigestByDate,
  getTodayCount,
  getStarredCount,
  getSettings,
} from '@/lib/storage/db';
import { feedFetcher } from '@/lib/fetcher/feed-fetcher';
import {
  discoverFeedsForUrl,
  normalizeFeedUrlForCompare,
  type DiscoveredFeed,
} from '@/lib/fetcher/feed-discovery';
import { generateDigest } from '@/lib/ai';
import { matchDigestItemToArticle } from '@/lib/ai/digest-match';
import { subscribeRefreshProgress, type RefreshProgressEvent } from '@/lib/events/broadcast';
import { updateUnreadBadge } from '@/lib/chrome/badge';
import { cn, extractExcerpt, formatRelativeTime, getLocalDateString } from '@/lib/utils';
import type { Article, Digest, DigestItem, Settings as AppSettings } from '@/types';

type PopupTab = 'unread' | 'digest' | 'starred';

const DIGEST_SEEN_STORAGE_KEY = 'rss-digest-last-seen';

function isDigestUnread(digest: Digest | undefined): boolean {
  if (!digest || digest.items.length === 0) return false;
  if (digest.date !== getLocalDateString()) return false;
  try {
    return localStorage.getItem(DIGEST_SEEN_STORAGE_KEY) !== `${digest.date}:${digest.generatedAt}`;
  } catch {
    return true;
  }
}

export async function openReaderPage(hash?: string): Promise<void> {
  const relativeUrl = hash ? `index.html#${hash}` : 'index.html';
  const baseUrl = chrome.runtime?.getURL?.('index.html');
  const fullUrl = chrome.runtime?.getURL?.(relativeUrl) || relativeUrl;

  if (baseUrl && chrome.tabs?.query && chrome.tabs?.update) {
    try {
      const existingTabs = await chrome.tabs.query({ url: `${baseUrl}*` });
      const targetTab = existingTabs.find(tab => typeof tab.id === 'number');
      if (targetTab?.id !== undefined) {
        await chrome.tabs.update(targetTab.id, { url: fullUrl, active: true });
        if (typeof targetTab.windowId === 'number') {
          await chrome.windows?.update?.(targetTab.windowId, { focused: true }).catch(() => {});
        }
        return;
      }
    } catch {
      // Fall back to creating a new tab
    }
  }

  await chrome.tabs.create({ url: relativeUrl });
}

interface StatusBannerState {
  message: string;
  variant?: 'default' | 'error';
  undoArticleIds?: string[];
}

export const PopupApp: React.FC = () => {
  useTheme();
  const { t } = useTranslation();

  const [activeTab, setActiveTab] = useState<PopupTab>('unread');
  const [unreadCount, setUnreadCount] = useState(0);
  const [todayCount, setTodayCount] = useState(0);
  const [starredCount, setStarredCount] = useState(0);
  const [feedCount, setFeedCount] = useState(0);
  const [failedFeedCount, setFailedFeedCount] = useState(0);
  const [unreadArticles, setUnreadArticles] = useState<Article[]>([]);
  const [starredArticles, setStarredArticles] = useState<Article[]>([]);
  const [digest, setDigest] = useState<Digest | undefined>();
  const [settings, setSettings] = useState<AppSettings | undefined>();
  const [feedMeta, setFeedMeta] = useState<Record<string, { title: string; favicon?: string }>>({});
  const [feedTitleById, setFeedTitleById] = useState<Map<string, string>>(new Map());
  const [subscribedFeedUrls, setSubscribedFeedUrls] = useState<Set<string>>(new Set());
  const [translatedTitles, setTranslatedTitles] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshProgress, setRefreshProgress] = useState<RefreshProgressEvent | null>(null);
  const [filterQuery, setFilterQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const [quickAddUrl, setQuickAddUrl] = useState('');
  const [subscribing, setSubscribing] = useState(false);
  const [subscribeError, setSubscribeError] = useState('');
  const [activeTabUrl, setActiveTabUrl] = useState<string | null>(null);
  const [discoveredFeeds, setDiscoveredFeeds] = useState<DiscoveredFeed[]>([]);
  const [discoverStatus, setDiscoverStatus] = useState<'idle' | 'loading' | 'done' | 'unsupported' | 'error'>('idle');
  const [discoveryTrigger, setDiscoveryTrigger] = useState<'auto' | 'manual'>('auto');
  const [justSubscribedUrls, setJustSubscribedUrls] = useState<Set<string>>(new Set());
  const [discoveryDismissed, setDiscoveryDismissed] = useState(false);
  const [subscribingUrl, setSubscribingUrl] = useState<string | null>(null);
  const [generatingDigest, setGeneratingDigest] = useState(false);
  const [statusBanner, setStatusBanner] = useState<StatusBannerState | null>(null);

  const discoverAbortRef = useRef<AbortController | null>(null);

  const tabRefs = useRef<Record<PopupTab, HTMLButtonElement | null>>({
    unread: null,
    digest: null,
    starred: null,
  });
  const quickAddInputRef = useRef<HTMLInputElement | null>(null);

  const loadData = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const today = getLocalDateString();
      const [
        feeds,
        recentUnread,
        starredResult,
        todayDigest,
        todayTotal,
        starredTotal,
        loadedSettings,
      ] = await Promise.all([
        db.feeds.toArray(),
        getRecentUnreadArticles(30),
        queryArticles({ filterBy: 'starred', sortBy: 'date-desc' }, { limit: 30 }),
        getDigestByDate(today),
        getTodayCount(),
        getStarredCount(),
        getSettings(),
      ]);

      const allIds = Array.from(
        new Set([
          ...recentUnread.map(a => a.id),
          ...starredResult.items.map(a => a.id),
        ])
      );
      const titleArtifacts =
        allIds.length > 0
          ? await db.articleArtifacts
              .where('articleId')
              .anyOf(allIds)
              .and(artifact => artifact.kind === 'title-translation' && artifact.status === 'completed')
              .toArray()
          : [];

      setTranslatedTitles(
        Object.fromEntries(
          titleArtifacts.flatMap(artifact => {
            const data = artifact.data as { translatedTitle?: string } | undefined;
            return data?.translatedTitle ? [[artifact.articleId, data.translatedTitle]] : [];
          })
        )
      );

      const meta: Record<string, { title: string; favicon?: string }> = {};
      const titleMap = new Map<string, string>();
      const urlSet = new Set<string>();
      let failed = 0;
      for (const feed of feeds) {
        const title = feed.title || feed.url;
        meta[feed.id] = { title, favicon: feed.favicon };
        titleMap.set(feed.id, title);
        urlSet.add(normalizeFeedUrlForCompare(feed.url));
        if (feed.lastFetchStatus === 'error') failed += 1;
      }

      setFeedMeta(meta);
      setFeedTitleById(titleMap);
      setSubscribedFeedUrls(urlSet);
      setFeedCount(feeds.length);
      setFailedFeedCount(failed);
      setUnreadCount(feeds.reduce((sum, feed) => sum + (feed.unreadCount || 0), 0));
      setTodayCount(todayTotal);
      setStarredCount(starredTotal);
      setUnreadArticles(recentUnread);
      setStarredArticles(starredResult.items);
      setDigest(todayDigest);
      setSettings(loadedSettings);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData(true).catch(error => console.error('Failed to load popup data:', error));
  }, [loadData]);

  useEffect(() => {
    let acceptSnapshot = true;
    const unsubscribe = subscribeRefreshProgress(event => {
      acceptSnapshot = false;
      setRefreshProgress(event.done ? null : event);
      setRefreshing(!event.done);
      if (event.done) void loadData();
    });

    // A live broadcast takes precedence over a delayed reply to the initial progress query.
    chrome.runtime?.sendMessage?.(
      { type: 'GET_REFRESH_PROGRESS' },
      (response?: { progress?: RefreshProgressEvent | null }) => {
        if (chrome.runtime?.lastError || !acceptSnapshot) return;
        const progress = response?.progress;
        if (progress && !progress.done && progress.total > 0) {
          setRefreshProgress(progress);
          setRefreshing(true);
        }
      }
    );
    return () => {
      acceptSnapshot = false;
      unsubscribe();
    };
  }, [loadData]);

  useEffect(() => {
    if (showQuickAdd) {
      quickAddInputRef.current?.focus();
    }
  }, [showQuickAdd]);

  const handleRefreshAll = () => {
    if (refreshing) return;
    setRefreshing(true);
    chrome.runtime?.sendMessage?.({ type: 'UPDATE_ALL_FEEDS', force: true }, async () => {
      setRefreshing(false);
      if (chrome.runtime?.lastError) {
        console.error(chrome.runtime.lastError.message);
      }
      await loadData();
      await updateUnreadBadge();
    });
  };

  const handleOpenOptions = () => {
    chrome.runtime?.openOptionsPage?.();
  };

  const runPageDiscovery = useCallback(async (manual = false) => {
    setDiscoveryTrigger(manual ? 'manual' : 'auto');
    if (manual) {
      setDiscoveryDismissed(false);
    }

    discoverAbortRef.current?.abort();
    const controller = new AbortController();
    discoverAbortRef.current = controller;

    if (!chrome.tabs?.query) {
      setActiveTabUrl(null);
      setDiscoveredFeeds([]);
      setDiscoverStatus('unsupported');
      return;
    }

    setDiscoverStatus('loading');
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const url = tabs?.[0]?.url;
      if (controller.signal.aborted) return;

      if (!url || !/^https?:\/\//i.test(url)) {
        setActiveTabUrl(null);
        setDiscoveredFeeds([]);
        setDiscoverStatus('unsupported');
        return;
      }

      setActiveTabUrl(url);
      const found = await discoverFeedsForUrl(url, controller.signal);
      if (controller.signal.aborted) return;
      setDiscoveredFeeds(found);
      setDiscoverStatus('done');
    } catch {
      if (controller.signal.aborted) return;
      setDiscoveredFeeds([]);
      setDiscoverStatus('error');
    }
  }, []);

  useEffect(() => {
    void runPageDiscovery(false);
    return () => {
      discoverAbortRef.current?.abort();
    };
  }, [runPageDiscovery]);

  const handleQuickSubscribe = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickAddUrl.trim();
    if (!trimmed || subscribing) return;
    if (subscribedFeedUrls.has(normalizeFeedUrlForCompare(trimmed))) {
      setSubscribeError(t('popup.alreadySubscribed'));
      return;
    }
    setSubscribeError('');
    setSubscribing(true);
    try {
      const feedId = await feedFetcher.subscribe(trimmed);
      const subscribedFeed = await db.feeds.get(feedId);
      setQuickAddUrl('');
      setShowQuickAdd(false);
      setStatusBanner({
        message: t('popup.subscribeSuccess', { title: subscribedFeed?.title || trimmed }),
      });
      await updateUnreadBadge();
      Promise.resolve(chrome.runtime?.sendMessage?.({ type: 'FEEDS_UPDATED' })).catch(() => {});
      await loadData();
    } catch (error) {
      setSubscribeError(error instanceof Error ? error.message : 'Failed to add feed');
    } finally {
      setSubscribing(false);
    }
  };

  const handleSubscribeDiscovered = async (feed: DiscoveredFeed) => {
    const key = normalizeFeedUrlForCompare(feed.url);
    if (subscribingUrl || subscribedFeedUrls.has(key)) return;
    setSubscribingUrl(feed.url);
    try {
      const feedId = await feedFetcher.subscribe(feed.url, undefined, {
        title: feed.title,
        htmlUrl: activeTabUrl || undefined,
      });
      const subscribedFeed = await db.feeds.get(feedId);
      setJustSubscribedUrls(prev => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      setStatusBanner({
        message: t('popup.subscribeSuccess', { title: subscribedFeed?.title || feed.title }),
      });
      await updateUnreadBadge();
      Promise.resolve(chrome.runtime?.sendMessage?.({ type: 'FEEDS_UPDATED' })).catch(() => {});
      await loadData();
    } catch (error) {
      setStatusBanner({
        message: error instanceof Error ? error.message : 'Failed to add feed',
        variant: 'error',
      });
    } finally {
      setSubscribingUrl(null);
    }
  };

  const handleOpenInReader = async (article: Article) => {
    await openReaderPage(`article=${encodeURIComponent(article.id)}`);
    if (!article.isRead) {
      await markArticleAsRead(article.id, true);
      await updateUnreadBadge();
      await loadData();
    }
  };

  const handleOpenExternal = async (article: Article) => {
    if (article.link) {
      await chrome.tabs.create({ url: article.link });
    }
    if (!article.isRead) {
      await markArticleAsRead(article.id, true);
      await updateUnreadBadge();
      await loadData();
    }
  };

  const handleMarkReadOnly = async (article: Article) => {
    await markArticleAsRead(article.id, true);
    await updateUnreadBadge();
    await loadData();
  };

  const handleToggleStar = async (article: Article) => {
    const nextStarred = !article.isStarred;
    const starredAt = nextStarred ? Date.now() : undefined;
    await db.articles.update(article.id, { isStarred: nextStarred, starredAt });
    await loadData();
  };

  const excerptByArticleId = useMemo(() => {
    const map = new Map<string, string>();
    for (const article of unreadArticles) {
      if (!map.has(article.id)) {
        map.set(article.id, article.summary?.text || extractExcerpt(article.description || article.content || '', 300));
      }
    }
    for (const article of starredArticles) {
      if (!map.has(article.id)) {
        map.set(article.id, article.summary?.text || extractExcerpt(article.description || article.content || '', 300));
      }
    }
    return map;
  }, [unreadArticles, starredArticles]);

  const filteredUnread = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return unreadArticles;
    return unreadArticles.filter(article => {
      const title = (translatedTitles[article.id] || article.title || '').toLowerCase();
      const feedTitle = (feedMeta[article.feedId]?.title || '').toLowerCase();
      return title.includes(q) || feedTitle.includes(q);
    });
  }, [unreadArticles, filterQuery, translatedTitles, feedMeta]);

  const filteredStarred = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return starredArticles;
    return starredArticles.filter(article => {
      const title = (translatedTitles[article.id] || article.title || '').toLowerCase();
      const feedTitle = (feedMeta[article.feedId]?.title || '').toLowerCase();
      return title.includes(q) || feedTitle.includes(q);
    });
  }, [starredArticles, filterQuery, translatedTitles, feedMeta]);

  const handleMarkVisibleRead = async () => {
    const targets = filteredUnread;
    if (targets.length === 0) return;
    const undoIds = targets.map(a => a.id);
    await bulkUpdateArticlesReadStatus(targets, true);
    await updateUnreadBadge();
    await loadData();
    setStatusBanner({
      message: t('popup.markedAllRead', { count: targets.length }),
      undoArticleIds: undoIds,
    });
  };

  const handleUndoMarkRead = async () => {
    if (!statusBanner?.undoArticleIds?.length) return;
    const undoIds = statusBanner.undoArticleIds;
    setStatusBanner(null);
    await restoreArticlesReadStatus(undoIds, false);
    await updateUnreadBadge();
    await loadData();
  };

  const handleDigestItemClick = async (item: DigestItem) => {
    let target = item.articleId ? await db.articles.get(item.articleId) : undefined;
    if (!target) {
      const recent = await db.articles.orderBy('pubDate').reverse().limit(400).toArray();
      target = matchDigestItemToArticle(item, recent, feedTitleById);
    }

    if (target) {
      await handleOpenInReader(target);
      return;
    }

    if (item.link && /^https?:\/\//i.test(item.link)) {
      await chrome.tabs.create({ url: item.link });
      return;
    }

    setStatusBanner({ message: t('popup.digestNotFound'), variant: 'error' });
  };

  const handleGenerateDigest = async () => {
    if (generatingDigest) return;
    setGeneratingDigest(true);
    try {
      const created = await generateDigest();
      setDigest(created);
      window.dispatchEvent(new CustomEvent('chrome-rss-digest-updated'));
    } catch (error) {
      setStatusBanner({
        message: error instanceof Error ? error.message : '生成简报失败',
        variant: 'error',
      });
    } finally {
      setGeneratingDigest(false);
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, current: PopupTab) => {
    const order: PopupTab[] = ['unread', 'digest', 'starred'];
    const idx = order.indexOf(current);
    let nextTab: PopupTab | undefined;
    if (e.key === 'ArrowRight') nextTab = order[(idx + 1) % order.length];
    else if (e.key === 'ArrowLeft') nextTab = order[(idx - 1 + order.length) % order.length];
    else if (e.key === 'Home') nextTab = order[0];
    else if (e.key === 'End') nextTab = order[order.length - 1];

    if (nextTab) {
      e.preventDefault();
      setActiveTab(nextTab);
      tabRefs.current[nextTab]?.focus();
    }
  };

  const visibleDiscoveredFeeds = useMemo(() => {
    if (discoveryTrigger === 'manual') return discoveredFeeds;
    if (loading) return [];
    return discoveredFeeds.filter(feed => {
      const key = normalizeFeedUrlForCompare(feed.url);
      return !subscribedFeedUrls.has(key) || justSubscribedUrls.has(key);
    });
  }, [discoveryTrigger, discoveredFeeds, loading, subscribedFeedUrls, justSubscribedUrls]);

  const digestUnread = isDigestUnread(digest);
  const digestHighCount = digest?.items.filter(item => item.importance === 'high').length || 0;

  const renderArticleList = (articles: Article[], emptyNode: React.ReactNode) => {
    if (loading) {
      return (
        <div className="space-y-2.5 p-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="space-y-1.5 rounded-lg border border-hairline p-2.5">
              <div className="h-3 w-24 rounded skeleton-shimmer" />
              <div className="h-4 w-full rounded skeleton-shimmer" />
            </div>
          ))}
        </div>
      );
    }

    if (articles.length === 0) return emptyNode;

    return (
      <ul className="flex-1 overflow-y-auto overscroll-contain p-1.5 space-y-1 min-h-0 editorial-scroll">
        {articles.map(article => {
          const feed = feedMeta[article.feedId];
          const isExpanded = expandedId === article.id;
          const displayTitle = translatedTitles[article.id] || article.title || 'Untitled';
          const summaryText = article.summary?.text;
          const previewExcerpt = excerptByArticleId.get(article.id) || '';

          return (
            <li
              key={article.id}
              className="group [contain:layout_style] rounded-lg border border-transparent bg-surface-paper/60 px-2.5 py-2 hover:border-hairline hover:bg-surface-hover/70"
            >
              {/* Meta + fixed-height overlay action buttons (zero layout shift on hover) */}
              <div className="relative flex h-6 items-center justify-between gap-2 text-[11px] text-ink-muted">
                <div className="min-w-0 flex items-center gap-1.5">
                  <FeedIcon
                    favicon={feed?.favicon}
                    title={feed?.title || 'RSS'}
                    size="xs"
                  />
                  <span className="truncate font-medium text-ink-secondary">
                    {feed?.title || 'RSS'}
                  </span>
                  {summaryText && (
                    <span className="rounded bg-editorial-accent-soft px-1 py-0.2 text-[9px] font-semibold text-editorial-accent flex-shrink-0">
                      AI
                    </span>
                  )}
                </div>

                <span className="tabular-nums text-[10px] text-ink-muted flex-shrink-0 opacity-100 group-hover:opacity-0 group-focus-within:opacity-0">
                  {formatRelativeTime(article.pubDate)}
                </span>

                <div className="absolute right-0 top-1/2 -translate-y-1/2 flex items-center gap-0.5 pl-4 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto bg-gradient-to-l from-[var(--surface-hover)] via-[var(--surface-hover)] to-transparent rounded-r">
                  <button
                    type="button"
                    aria-label={isExpanded ? t('popup.collapsePreview') : t('popup.preview')}
                    aria-expanded={isExpanded}
                    onClick={() => setExpandedId(isExpanded ? null : article.id)}
                    className={cn(
                      'inline-flex h-6 w-6 items-center justify-center rounded text-ink-muted hover:bg-surface-elevated hover:text-ink-primary',
                      isExpanded && 'bg-surface-elevated text-editorial-accent'
                    )}
                  >
                    {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    aria-label={article.isStarred ? t('popup.unstar') : t('popup.star')}
                    onClick={() => void handleToggleStar(article)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-ink-muted hover:bg-surface-elevated hover:text-amber-500"
                  >
                    <Star className={cn('h-3.5 w-3.5', article.isStarred && 'fill-amber-500 text-amber-500')} />
                  </button>
                  {!article.isRead && (
                    <button
                      type="button"
                      aria-label={t('popup.markRead')}
                      onClick={() => void handleMarkReadOnly(article)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-ink-muted hover:bg-surface-elevated hover:text-editorial-accent"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {article.link && (
                    <button
                      type="button"
                      aria-label={t('popup.openOriginal')}
                      onClick={() => void handleOpenExternal(article)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-ink-muted hover:bg-surface-elevated hover:text-ink-primary"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Primary title trigger */}
              <button
                type="button"
                onClick={() => void handleOpenInReader(article)}
                className="mt-1 block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-editorial-accent rounded"
              >
                <p className="line-clamp-2 text-[13px] font-medium leading-snug text-ink-primary group-hover:text-editorial-accent">
                  {displayTitle}
                </p>
                {!isExpanded && previewExcerpt && (
                  <p className="mt-0.5 line-clamp-1 text-[11px] text-ink-muted">
                    {previewExcerpt}
                  </p>
                )}
              </button>

              {/* Inline expandable summary/preview */}
              {isExpanded && (
                <div className="mt-2 rounded-md border border-hairline bg-surface-elevated p-2.5 space-y-2 text-xs">
                  {summaryText && (
                    <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-editorial-accent">
                      <Sparkles className="h-3 w-3" />
                      <span>{t('popup.aiSummaryLabel')}</span>
                    </div>
                  )}
                  <p className="text-[12px] leading-relaxed text-ink-secondary">
                    {previewExcerpt || t('articleReader.noContent')}
                  </p>
                  <div className="flex items-center justify-end gap-2 pt-1 border-t border-hairline">
                    {article.link && (
                      <button
                        type="button"
                        onClick={() => void handleOpenExternal(article)}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-ink-secondary hover:bg-surface-hover hover:text-ink-primary"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span>{t('popup.openOriginal')}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleOpenInReader(article)}
                      className="inline-flex items-center gap-1 rounded bg-editorial-accent-soft px-2 py-1 text-[11px] font-medium text-editorial-accent hover:bg-editorial-accent hover:text-editorial-accent-ink transition-colors"
                    >
                      <BookOpen className="h-3 w-3" />
                      <span>{t('popup.openReader')}</span>
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div className="flex h-full w-full flex-col bg-surface-paper text-ink-primary">
      {/* Compact Header */}
      <header className="border-b border-hairline bg-surface-paper px-3 py-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-editorial-accent text-editorial-accent-ink shadow-xs">
              <Rss className="h-4 w-4" />
            </div>
            <h1 className="font-editorial-serif text-[15px] font-semibold text-ink-primary truncate">
              {t('popup.title')}
            </h1>
            <span
              className={cn(
                'tabular-nums inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold flex-shrink-0',
                unreadCount > 0
                  ? 'bg-editorial-accent-soft text-editorial-accent'
                  : 'bg-surface-rail text-ink-muted'
              )}
            >
              {unreadCount > 0
                ? t('popup.unreadBadge', { count: unreadCount })
                : t('popup.allCaughtUpBadge')}
            </span>
          </div>

          <div className="flex items-center gap-1 flex-shrink-0">
            <button
              type="button"
              aria-label={t('popup.quickAdd')}
              aria-expanded={showQuickAdd}
              title={t('popup.quickAdd')}
              onClick={() => {
                setShowQuickAdd(prev => !prev);
                setSubscribeError('');
              }}
              className={cn(
                'inline-flex h-7 w-7 items-center justify-center rounded-lg border border-hairline bg-surface-elevated text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary',
                showQuickAdd && 'border-editorial-accent/50 bg-editorial-accent-soft text-editorial-accent'
              )}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={t('popup.refresh')}
              title={t('popup.refresh')}
              disabled={refreshing}
              onClick={handleRefreshAll}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-hairline bg-surface-elevated text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary disabled:opacity-50"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            </button>
            <button
              type="button"
              aria-label={t('popup.settings')}
              title={t('popup.settings')}
              onClick={handleOpenOptions}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-hairline bg-surface-elevated text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
            <Button
              variant="default"
              size="sm"
              onClick={() => void openReaderPage()}
              className="h-7 gap-1 px-2.5 text-xs"
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>{t('popup.openMain')}</span>
            </Button>
          </div>
        </div>

        {/* Live refresh progress bar */}
        {refreshProgress && !refreshProgress.done && refreshProgress.total > 0 && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-ink-muted tabular-nums">
              <span className="truncate">{refreshProgress.currentFeedTitle || t('common.loading')}</span>
              <span>
                {t('popup.refreshingStatus', {
                  completed: refreshProgress.completed,
                  total: refreshProgress.total,
                })}
              </span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-surface-rail">
              <div
                className="h-full bg-editorial-accent transition-all duration-200"
                style={{
                  width: `${Math.min(100, Math.round((refreshProgress.completed / refreshProgress.total) * 100))}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* Inline Quick-Subscribe form */}
        {showQuickAdd && (
          <form onSubmit={e => void handleQuickSubscribe(e)} className="space-y-1.5 pt-0.5">
            <div className="flex items-center gap-1.5">
              <label htmlFor="popup-quick-add-url" className="sr-only">
                {t('popup.quickAdd')}
              </label>
              <input
                ref={quickAddInputRef}
                id="popup-quick-add-url"
                type="url"
                required
                value={quickAddUrl}
                onChange={e => setQuickAddUrl(e.target.value)}
                placeholder={t('popup.addFeedPlaceholder')}
                className="h-7 flex-1 rounded-md border border-hairline-strong bg-surface-elevated px-2.5 text-xs text-ink-primary placeholder:text-ink-muted focus:border-editorial-accent focus:outline-none"
              />
              <Button
                type="submit"
                size="sm"
                disabled={subscribing || !quickAddUrl.trim()}
                className="h-7 px-2.5 text-xs"
              >
                {subscribing ? t('popup.subscribing') : t('popup.subscribe')}
              </Button>
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
              <button
                type="button"
                disabled={discoverStatus === 'loading'}
                onClick={() => void runPageDiscovery(true)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-editorial-accent hover:bg-editorial-accent-soft disabled:opacity-60"
              >
                <Search className="h-3 w-3" />
                <span>
                  {discoverStatus === 'loading' ? t('popup.discovering') : t('popup.discoverFeeds')}
                </span>
              </button>
              {discoverStatus === 'done' && discoveredFeeds.length === 0 && (
                <span className="truncate">{t('popup.noFeedsFound')}</span>
              )}
              {discoverStatus === 'unsupported' && (
                <span className="truncate">{t('popup.discoverUnavailable')}</span>
              )}
              {discoverStatus === 'error' && (
                <span className="truncate text-red-600 dark:text-red-400">{t('popup.noFeedsFound')}</span>
              )}
            </div>
            {subscribeError && (
              <p className="text-[11px] text-red-600 dark:text-red-400">{subscribeError}</p>
            )}
          </form>
        )}
      </header>

      {/* Discovered feeds on the active tab */}
      {visibleDiscoveredFeeds.length > 0 && !discoveryDismissed && (
        <section
          aria-label={t('popup.discoveredCount', { count: visibleDiscoveredFeeds.length })}
          className="border-b border-hairline bg-editorial-accent-soft/45 px-3 py-2 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-editorial-accent min-w-0">
              <Rss className="h-3 w-3 flex-shrink-0" />
              <span className="truncate">
                {t('popup.discoveredCount', { count: visibleDiscoveredFeeds.length })}
              </span>
            </div>
            <button
              type="button"
              aria-label={t('common.close')}
              onClick={() => setDiscoveryDismissed(true)}
              className="rounded p-0.5 text-ink-muted hover:bg-surface-elevated hover:text-ink-primary flex-shrink-0"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <ul className="max-h-32 overflow-y-auto space-y-1 editorial-scroll">
            {visibleDiscoveredFeeds.map(feed => {
              const isSubscribed = subscribedFeedUrls.has(normalizeFeedUrlForCompare(feed.url));
              const isAdding = subscribingUrl === feed.url;
              return (
                <li
                  key={feed.url}
                  className="flex items-center justify-between gap-2 rounded-md border border-hairline bg-surface-elevated/90 px-2 py-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate text-[12px] font-medium text-ink-primary">
                        {feed.title}
                      </span>
                      <span className="flex-shrink-0 rounded bg-surface-rail px-1 py-0.2 text-[9px] font-semibold uppercase text-ink-muted">
                        {feed.type}
                      </span>
                    </div>
                    <p className="truncate text-[10px] text-ink-muted">{feed.url}</p>
                  </div>
                  <button
                    type="button"
                    disabled={isSubscribed || isAdding || subscribingUrl !== null}
                    onClick={() => void handleSubscribeDiscovered(feed)}
                    className={cn(
                      'inline-flex h-6 flex-shrink-0 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors',
                      isSubscribed
                        ? 'bg-surface-rail text-ink-muted cursor-default'
                        : 'bg-editorial-accent text-editorial-accent-ink hover:opacity-90 disabled:opacity-60'
                    )}
                  >
                    {isSubscribed ? (
                      <>
                        <Check className="h-3 w-3" />
                        <span>{t('popup.subscribed')}</span>
                      </>
                    ) : isAdding ? (
                      <span>{t('popup.subscribing')}</span>
                    ) : (
                      <>
                        <Plus className="h-3 w-3" />
                        <span>{t('popup.subscribe')}</span>
                      </>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Polite live-region status & undo banner */}
      {statusBanner && (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            'flex items-center justify-between gap-2 border-b border-hairline px-3 py-1.5 text-xs',
            statusBanner.variant === 'error'
              ? 'bg-red-50/80 text-red-700 dark:bg-red-950/30 dark:text-red-300'
              : 'bg-editorial-accent-soft/70 text-ink-primary'
          )}
        >
          <span className="truncate">{statusBanner.message}</span>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {statusBanner.undoArticleIds && (
              <button
                type="button"
                onClick={() => void handleUndoMarkRead()}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold text-editorial-accent hover:bg-surface-elevated"
              >
                <Undo2 className="h-3 w-3" />
                <span>{t('common.undo')}</span>
              </button>
            )}
            <button
              type="button"
              aria-label={t('common.close')}
              onClick={() => setStatusBanner(null)}
              className="rounded p-0.5 text-ink-muted hover:text-ink-primary"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}

      {/* Accessible 3-tab Switcher */}
      <div
        role="tablist"
        aria-label={t('popup.tabsLabel')}
        className="grid grid-cols-3 border-b border-hairline bg-surface-rail/60 px-2"
      >
        <button
          ref={el => {
            tabRefs.current.unread = el;
          }}
          type="button"
          role="tab"
          id="popup-tab-unread"
          aria-selected={activeTab === 'unread'}
          tabIndex={activeTab === 'unread' ? 0 : -1}
          onClick={() => setActiveTab('unread')}
          onKeyDown={e => handleTabKeyDown(e, 'unread')}
          className={cn(
            'popup-tab flex items-center justify-center gap-1.5 py-2 text-xs font-medium transition-colors',
            activeTab === 'unread' ? 'text-editorial-accent' : 'text-ink-muted hover:text-ink-primary'
          )}
        >
          <span>{t('popup.tabUnread')}</span>
          <span className="tabular-nums rounded-full bg-surface-elevated px-1.5 py-0.2 text-[10px] text-ink-secondary">
            {unreadCount}
          </span>
        </button>

        <button
          ref={el => {
            tabRefs.current.digest = el;
          }}
          type="button"
          role="tab"
          id="popup-tab-digest"
          aria-selected={activeTab === 'digest'}
          tabIndex={activeTab === 'digest' ? 0 : -1}
          onClick={() => setActiveTab('digest')}
          onKeyDown={e => handleTabKeyDown(e, 'digest')}
          className={cn(
            'popup-tab flex items-center justify-center gap-1.5 py-2 text-xs font-medium transition-colors',
            activeTab === 'digest' ? 'text-editorial-accent' : 'text-ink-muted hover:text-ink-primary'
          )}
        >
          <span>{t('popup.tabDigest')}</span>
          {digestUnread && (
            <span
              aria-label="今日简报未读"
              className="h-1.5 w-1.5 rounded-full bg-editorial-accent"
            />
          )}
        </button>

        <button
          ref={el => {
            tabRefs.current.starred = el;
          }}
          type="button"
          role="tab"
          id="popup-tab-starred"
          aria-selected={activeTab === 'starred'}
          tabIndex={activeTab === 'starred' ? 0 : -1}
          onClick={() => setActiveTab('starred')}
          onKeyDown={e => handleTabKeyDown(e, 'starred')}
          className={cn(
            'popup-tab flex items-center justify-center gap-1.5 py-2 text-xs font-medium transition-colors',
            activeTab === 'starred' ? 'text-editorial-accent' : 'text-ink-muted hover:text-ink-primary'
          )}
        >
          <span>{t('popup.tabStarred')}</span>
          <span className="tabular-nums rounded-full bg-surface-elevated px-1.5 py-0.2 text-[10px] text-ink-secondary">
            {starredCount}
          </span>
        </button>
      </div>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-h-0 overflow-hidden bg-surface-list">
        {activeTab === 'unread' && (
          <div
            role="tabpanel"
            aria-labelledby="popup-tab-unread"
            tabIndex={0}
            className="flex-1 flex flex-col min-h-0 focus:outline-none"
          >
            {/* Sticky Filter & Batch-Read Bar */}
            {unreadArticles.length > 0 && (
              <div className="flex items-center gap-1.5 border-b border-hairline bg-surface-paper/90 px-2.5 py-1.5">
                <div className="relative flex-1 min-w-0">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink-muted" />
                  <label htmlFor="popup-filter-unread" className="sr-only">
                    {t('popup.filterPlaceholder')}
                  </label>
                  <input
                    id="popup-filter-unread"
                    type="text"
                    value={filterQuery}
                    onChange={e => setFilterQuery(e.target.value)}
                    placeholder={t('popup.filterPlaceholder')}
                    className="h-7 w-full rounded-md border border-hairline bg-surface-elevated pl-6 pr-6 text-xs text-ink-primary placeholder:text-ink-muted focus:border-editorial-accent focus:outline-none"
                  />
                  {filterQuery && (
                    <button
                      type="button"
                      aria-label={t('articleList.clearSearch')}
                      onClick={() => setFilterQuery('')}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-muted hover:text-ink-primary"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={filteredUnread.length === 0}
                  onClick={() => void handleMarkVisibleRead()}
                  className="inline-flex h-7 flex-shrink-0 items-center gap-1 rounded-md border border-hairline bg-surface-elevated px-2 text-[11px] font-medium text-ink-secondary transition-colors hover:border-editorial-accent/40 hover:text-editorial-accent disabled:opacity-40"
                >
                  <CheckCheck className="h-3 w-3" />
                  <span>{t('popup.markAllRead')}</span>
                </button>
              </div>
            )}

            {renderArticleList(
              filteredUnread,
              filterQuery.trim() ? (
                <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                  <p className="text-xs text-ink-muted">
                    {t('popup.emptyFilter', { query: filterQuery.trim() })}
                  </p>
                  <button
                    type="button"
                    onClick={() => setFilterQuery('')}
                    className="mt-2 text-xs font-medium text-editorial-accent hover:underline"
                  >
                    {t('articleList.clearSearch')}
                  </button>
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center px-6 text-center space-y-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-editorial-accent-soft text-editorial-accent">
                    <CheckCheck className="h-5 w-5" />
                  </div>
                  <p className="text-xs font-medium text-ink-secondary">{t('popup.empty')}</p>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setActiveTab('digest')}
                      className="h-7 gap-1 text-xs"
                    >
                      <Newspaper className="h-3 w-3" />
                      <span>{t('popup.tabDigest')}</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleRefreshAll}
                      disabled={refreshing}
                      className="h-7 gap-1 text-xs"
                    >
                      <RefreshCw className={cn('h-3 w-3', refreshing && 'animate-spin')} />
                      <span>{t('popup.refresh')}</span>
                    </Button>
                  </div>
                </div>
              )
            )}
          </div>
        )}

        {activeTab === 'digest' && (
          <div
            role="tabpanel"
            aria-labelledby="popup-tab-digest"
            tabIndex={0}
            className="flex-1 flex flex-col min-h-0 focus:outline-none"
          >
            {digest && digest.items.length > 0 ? (
              <div className="flex-1 overflow-y-auto overscroll-contain p-2.5 space-y-2.5 min-h-0 editorial-scroll">
                {/* Compact Overview Card */}
                <div className="rounded-xl border border-hairline-strong bg-surface-elevated p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-editorial-accent">
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>{t('popup.digestOverview')}</span>
                    </div>
                    <span className="tabular-nums text-[10px] text-ink-muted">
                      {digest.items.length} 条{digestHighCount > 0 ? ` · ${digestHighCount} 重要` : ''}
                    </span>
                  </div>
                  {digest.overview && (
                    <p className="text-xs leading-relaxed text-ink-primary">{digest.overview}</p>
                  )}
                  {digest.themes && digest.themes.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {digest.themes.slice(0, 4).map(theme => (
                        <span
                          key={theme}
                          className="rounded-full border border-hairline bg-surface-rail px-2 py-0.5 text-[10px] text-ink-secondary"
                        >
                          # {theme}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Digest Items */}
                <ul className="space-y-1.5">
                  {digest.items.map((item, idx) => {
                    const importanceLabel =
                      item.importance === 'high'
                        ? t('popup.importanceHigh')
                        : item.importance === 'medium'
                          ? t('popup.importanceMedium')
                          : t('popup.importanceLow');

                    return (
                      <li key={`${item.articleId || 'digest'}-${idx}`}>
                        <button
                          type="button"
                          onClick={() => void handleDigestItemClick(item)}
                          className="group w-full rounded-lg border border-hairline bg-surface-paper p-2.5 text-left transition-colors hover:border-hairline-strong hover:bg-surface-hover/60"
                        >
                          <div className="flex items-center justify-between gap-2 text-[10px]">
                            <span className="truncate font-medium text-ink-muted">
                              {item.feedTitle}
                            </span>
                            <span
                              className={cn(
                                'rounded-full px-1.5 py-0.2 font-medium flex-shrink-0',
                                item.importance === 'high'
                                  ? 'bg-editorial-accent-soft text-editorial-accent'
                                  : item.importance === 'medium'
                                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                    : 'bg-surface-rail text-ink-muted'
                              )}
                            >
                              {importanceLabel}
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-ink-primary group-hover:text-editorial-accent transition-colors">
                            {item.title}
                          </p>
                          {item.summary && (
                            <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-ink-secondary">
                              {item.summary}
                            </p>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center px-6 text-center space-y-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-editorial-accent-soft text-editorial-accent">
                  <Newspaper className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <p className="font-editorial-serif text-sm font-semibold text-ink-primary">
                    {t('popup.emptyDigestTitle')}
                  </p>
                  <p className="text-xs text-ink-muted leading-relaxed">
                    {t('popup.emptyDigestDesc')}
                  </p>
                </div>
                {settings?.enableAI ? (
                  <Button
                    size="sm"
                    onClick={() => void handleGenerateDigest()}
                    disabled={generatingDigest}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>
                      {generatingDigest ? t('popup.generatingDigest') : t('popup.generateDigest')}
                    </span>
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      window.open(chrome.runtime?.getURL?.('options.html#ai-services'), '_blank')
                    }
                    className="h-8 gap-1.5 text-xs"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    <span>{t('popup.setupAI')}</span>
                  </Button>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'starred' && (
          <div
            role="tabpanel"
            aria-labelledby="popup-tab-starred"
            tabIndex={0}
            className="flex-1 flex flex-col min-h-0 focus:outline-none"
          >
            {starredArticles.length > 0 && (
              <div className="border-b border-hairline bg-surface-paper/90 px-2.5 py-1.5">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink-muted" />
                  <label htmlFor="popup-filter-starred" className="sr-only">
                    {t('popup.filterPlaceholder')}
                  </label>
                  <input
                    id="popup-filter-starred"
                    type="text"
                    value={filterQuery}
                    onChange={e => setFilterQuery(e.target.value)}
                    placeholder={t('popup.filterPlaceholder')}
                    className="h-7 w-full rounded-md border border-hairline bg-surface-elevated pl-6 pr-6 text-xs text-ink-primary placeholder:text-ink-muted focus:border-editorial-accent focus:outline-none"
                  />
                  {filterQuery && (
                    <button
                      type="button"
                      aria-label={t('articleList.clearSearch')}
                      onClick={() => setFilterQuery('')}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-muted hover:text-ink-primary"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            )}

            {renderArticleList(
              filteredStarred,
              filterQuery.trim() ? (
                <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                  <p className="text-xs text-ink-muted">
                    {t('popup.emptyFilter', { query: filterQuery.trim() })}
                  </p>
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center px-6 text-center space-y-2">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10 text-amber-500">
                    <Star className="h-5 w-5" />
                  </div>
                  <p className="text-xs font-medium text-ink-secondary">{t('popup.emptyStarred')}</p>
                  <p className="text-[11px] text-ink-muted">{t('popup.emptyStarredHint')}</p>
                </div>
              )
            )}
          </div>
        )}
      </main>

      {/* Contextual Footer */}
      <footer className="flex items-center justify-between gap-2 border-t border-hairline bg-surface-paper px-3 py-2 text-[11px] text-ink-muted">
        <div className="flex items-center gap-2 min-w-0 tabular-nums">
          <span className="truncate">
            {t('popup.todaySummary', { today: todayCount, feeds: feedCount })}
          </span>
          {failedFeedCount > 0 && (
            <button
              type="button"
              onClick={() => void openReaderPage()}
              className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300 flex-shrink-0 hover:bg-amber-500/25"
            >
              <AlertTriangle className="h-2.5 w-2.5" />
              <span>{t('popup.failedFeeds', { count: failedFeedCount })}</span>
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() =>
            void openReaderPage(
              activeTab === 'digest'
                ? 'view=digest'
                : activeTab === 'starred'
                  ? 'view=starred'
                  : 'view=unread'
            )
          }
          className="inline-flex items-center gap-1 font-medium text-editorial-accent hover:underline flex-shrink-0"
        >
          <span>
            {activeTab === 'digest'
              ? t('popup.viewFullDigest')
              : activeTab === 'starred'
                ? t('popup.viewAllStarred')
                : t('popup.viewAllUnread')}
          </span>
          <ArrowRight className="h-3 w-3" />
        </button>
      </footer>
    </div>
  );
};
