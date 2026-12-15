import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Newspaper,
  RefreshCw,
  ExternalLink,
  Sparkles,
  BookOpen,
  Star,
  Clock,
  Settings,
  ArrowRight,
  CheckCircle2,
} from 'lucide-react';
import { ScrollArea } from '@/components/ui/ScrollArea';
import { Button } from '@/components/ui/Button';
import { FeedIcon } from '@/components/ui/FeedIcon';
import { showToast } from '@/components/ui/Toast';
import { useAppStore } from '@/store';
import {
  db,
  getRecentDigests,
  markArticleAsRead as persistReadStatus,
} from '@/lib/storage/db';
import { generateDigest } from '@/lib/ai';
import { matchDigestItemToArticle } from '@/lib/ai/digest-match';
import { updateUnreadBadge } from '@/lib/chrome/badge';
import { emitArticleUpdated, subscribeArticleUpdated } from '@/lib/events/articles';
import { cn, formatRelativeTime, getLocalDateString } from '@/lib/utils';
import type { Article, Digest, DigestItem, TitleTranslationData } from '@/types';

const DIGEST_SEEN_STORAGE_KEY = 'rss-digest-last-seen';

function markTodayDigestSeen(digest: Digest, today: string): void {
  if (digest.date !== today) return;
  try {
    localStorage.setItem(DIGEST_SEEN_STORAGE_KEY, `${digest.date}:${digest.generatedAt}`);
  } catch {
    // ignore storage failures
  }
  window.dispatchEvent(new CustomEvent('chrome-rss-digest-viewed'));
}

function formatDigestDateLabel(dateStr: string, today: string): string {
  if (dateStr === today) return '今天';
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const target = new Date(y, m - 1, d);
  const [ty, tm, td] = today.split('-').map(Number);
  const todayDate = new Date(ty, tm - 1, td);
  const diffDays = Math.round((todayDate.getTime() - target.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays === 1) return '昨天';
  return `${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function formatMastheadDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const date = new Date(y, m - 1, d);
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${y} 年 ${m} 月 ${d} 日 · ${weekdays[date.getDay()]}`;
}

export const DigestView: React.FC = () => {
  const { setUIState, feeds, settings, updateFeedLocal } = useAppStore();
  const [recentDigests, setRecentDigests] = useState<Digest[]>([]);
  const [selectedDate, setSelectedDate] = useState<string>(() => getLocalDateString());
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [articlePresentation, setArticlePresentation] = useState<Record<string, { title?: string }>>({});
  const [hydratedArticles, setHydratedArticles] = useState<Map<DigestItem, Article>>(new Map());
  const [directMatchCount, setDirectMatchCount] = useState(0);
  const [importanceFilter, setImportanceFilter] = useState<'all' | 'high' | 'medium' | 'low'>('all');
  const [activeTheme, setActiveTheme] = useState<string | null>(null);

  const today = getLocalDateString();
  const feedsRef = useRef(feeds);
  feedsRef.current = feeds;

  const digest = useMemo(() => {
    if (recentDigests.length === 0) return undefined;
    return recentDigests.find(d => d.date === selectedDate) ?? recentDigests[0];
  }, [recentDigests, selectedDate]);

  const feedMap = useMemo(
    () => new Map(feeds.map(feed => [feed.id, feed])),
    [feeds]
  );

  const getFeedTitleById = useCallback(async (): Promise<Map<string, string>> => {
    const sourceFeeds = feedsRef.current.length > 0 ? feedsRef.current : await db.feeds.toArray();
    return new Map(sourceFeeds.map(feed => [feed.id, feed.title || feed.url]));
  }, []);

  const hydrateDigestItems = useCallback(async (targetDigest: Digest | undefined) => {
    if (!targetDigest || targetDigest.items.length === 0) {
      setArticlePresentation({});
      setHydratedArticles(new Map());
      setDirectMatchCount(0);
      return;
    }

    const articleIds = targetDigest.items.map(item => item.articleId).filter(Boolean);
    const directRows = articleIds.length > 0
      ? await db.articles.where('id').anyOf(articleIds).toArray()
      : [];

    const directById = new Map(directRows.map(row => [row.id, row]));
    const unmatchedItems = targetDigest.items.filter(item => !directById.has(item.articleId));
    const [recentRows, feedTitleById] = unmatchedItems.length > 0
      ? await Promise.all([
          db.articles.orderBy('pubDate').reverse().limit(800).toArray(),
          getFeedTitleById(),
        ])
      : [[], new Map<string, string>()];

    const resolvedMap = new Map<DigestItem, Article>();
    const usedArticleIds = new Set<string>();
    let directHits = 0;

    for (const item of targetDigest.items) {
      const direct = directById.get(item.articleId);
      if (direct) {
        directHits += 1;
        resolvedMap.set(item, direct);
        usedArticleIds.add(direct.id);
      }
    }

    for (const item of targetDigest.items) {
      if (resolvedMap.has(item)) continue;
      const match = matchDigestItemToArticle(item, recentRows, feedTitleById, usedArticleIds);
      if (match) {
        resolvedMap.set(item, match);
        usedArticleIds.add(match.id);
      }
    }

    const artifactLookupIds = Array.from(
      new Set([
        ...articleIds,
        ...Array.from(resolvedMap.values()).map(article => article.id),
      ])
    );

    const artifacts = artifactLookupIds.length > 0
      ? await db.articleArtifacts.where('articleId').anyOf(artifactLookupIds).toArray()
      : [];

    const presentation: Record<string, { title?: string }> = {};
    artifacts.forEach(artifact => {
      if (artifact.status !== 'completed') return;
      const current = presentation[artifact.articleId] || {};
      if (artifact.kind === 'title-translation') {
        current.title = (artifact.data as TitleTranslationData | undefined)?.translatedTitle;
      }
      presentation[artifact.articleId] = current;
    });

    setDirectMatchCount(directHits);
    setArticlePresentation(presentation);
    setHydratedArticles(resolvedMap);
  }, [getFeedTitleById]);

  const loadDigests = useCallback(async (preferDate?: string) => {
    setLoading(true);
    try {
      const list = await getRecentDigests(14);
      setRecentDigests(list);
      const targetDate = preferDate ?? selectedDate;
      const target = list.find(d => d.date === targetDate) ?? list[0];
      if (target) {
        if (preferDate && target.date !== selectedDate) {
          setSelectedDate(target.date);
        }
        markTodayDigestSeen(target, today);
      }
      await hydrateDigestItems(target);
    } catch (err) {
      console.error('Failed to load digest:', err);
    } finally {
      setLoading(false);
    }
  }, [hydrateDigestItems, selectedDate, today]);

  useEffect(() => {
    void loadDigests(today);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [today]);

  useEffect(() => {
    if (!digest) return;
    markTodayDigestSeen(digest, today);
    void hydrateDigestItems(digest);
  }, [digest, hydrateDigestItems, today]);

  useEffect(() => {
    const onMessage = (message: { type?: string }) => {
      if (message?.type === 'DIGEST_UPDATED') {
        void loadDigests(today);
      }
    };
    chrome.runtime?.onMessage?.addListener(onMessage);
    return () => chrome.runtime?.onMessage?.removeListener(onMessage);
  }, [loadDigests, today]);

  // Keep read/starred status synced with ArticleReader / ArticleList
  useEffect(() => {
    return subscribeArticleUpdated(({ id, updates }) => {
      setHydratedArticles(prev => {
        let changed = false;
        const next = new Map(prev);
        next.forEach((article, key) => {
          if (article.id === id) {
            next.set(key, { ...article, ...updates });
            changed = true;
          }
        });
        return changed ? next : prev;
      });
    });
  }, []);

  const handleRefresh = async () => {
    setGenerating(true);
    setError(null);
    try {
      const created = await generateDigest();
      setSelectedDate(created.date);
      const list = await getRecentDigests(14);
      setRecentDigests(list);
      markTodayDigestSeen(created, today);
      window.dispatchEvent(new CustomEvent('chrome-rss-digest-updated'));
      await hydrateDigestItems(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成简报失败');
    } finally {
      setGenerating(false);
    }
  };

  const resolveArticleForItem = async (item: DigestItem): Promise<Article | undefined> => {
    const cached = hydratedArticles.get(item);
    if (cached) return cached;

    if (item.articleId) {
      const byId = await db.articles.get(item.articleId);
      if (byId) return byId;
    }

    const [recent, feedTitleById] = await Promise.all([
      db.articles.orderBy('pubDate').reverse().limit(800).toArray(),
      getFeedTitleById(),
    ]);
    return matchDigestItemToArticle(item, recent, feedTitleById);
  };

  const handleArticleClick = async (item: DigestItem) => {
    const target = await resolveArticleForItem(item);
    if (target) {
      if (!target.isRead) {
        const result = await persistReadStatus(target.id, true);
        if (result) {
          updateFeedLocal(result.feedId, { unreadCount: result.unreadCount });
          emitArticleUpdated(target.id, { isRead: true, readAt: result.readAt }, { isRead: false }, 'click');
          await updateUnreadBadge();
        }
      }
      setUIState({
        specialView: undefined,
        selectedFeedId: undefined,
        selectedFolderId: undefined,
        searchQuery: '',
        filterBy: 'all',
        selectedArticleId: target.id,
      });
      return;
    }

    if (item.link && /^https?:\/\//i.test(item.link)) {
      window.open(item.link, '_blank', 'noopener,noreferrer');
      showToast({ title: '原文已不在本地库中，已在新标签页打开' });
    } else {
      showToast({ title: '未找到对应的本地文章，可点击右上角「刷新简报」重新生成', variant: 'error' });
    }
  };

  const handleToggleStar = async (e: React.MouseEvent, item: DigestItem) => {
    e.stopPropagation();
    const target = await resolveArticleForItem(item);
    if (!target) return;
    const newStarred = !target.isStarred;
    const starredAt = newStarred ? Date.now() : undefined;
    await db.articles.update(target.id, { isStarred: newStarred, starredAt });
    setHydratedArticles(prev => {
      const next = new Map(prev);
      next.set(item, { ...target, isStarred: newStarred, starredAt });
      return next;
    });
    emitArticleUpdated(target.id, { isStarred: newStarred, starredAt }, { isStarred: target.isStarred });
  };

  const filteredItems = useMemo(() => {
    if (!digest) return [];
    return digest.items.filter(item => {
      if (importanceFilter !== 'all' && item.importance !== importanceFilter) return false;
      if (activeTheme) {
        const haystack = `${item.title} ${item.summary} ${item.reason || ''} ${(item.tags || []).join(' ')}`.toLowerCase();
        if (!haystack.includes(activeTheme.toLowerCase())) return false;
      }
      return true;
    });
  }, [digest, importanceFilter, activeTheme]);

  const highItems = useMemo(() => filteredItems.filter(item => item.importance === 'high'), [filteredItems]);
  const mediumItems = useMemo(() => filteredItems.filter(item => item.importance === 'medium'), [filteredItems]);
  const lowItems = useMemo(() => filteredItems.filter(item => item.importance === 'low'), [filteredItems]);

  const stats = useMemo(() => {
    const items = digest?.items || [];
    const highCount = items.filter(i => i.importance === 'high').length;
    const readCount = items.filter(i => hydratedArticles.get(i)?.isRead).length;
    return {
      total: items.length,
      highCount,
      readCount,
      sourceCount: digest?.sourceArticleCount,
    };
  }, [digest, hydratedArticles]);

  const renderItemMeta = (item: DigestItem) => {
    const article = hydratedArticles.get(item);
    const feed = feedMap.get(article?.feedId || item.feedId);
    const pubDate = article?.pubDate ?? item.pubDate;
    const isUnread = article ? !article.isRead : false;

    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
        {isUnread && (
          <span
            aria-label="未读"
            className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-editorial-accent"
          />
        )}
        <FeedIcon favicon={feed?.favicon} title={feed?.title || item.feedTitle} size="xs" />
        <span className="font-medium text-ink-secondary">{feed?.title || item.feedTitle}</span>
        {pubDate && (
          <>
            <span>·</span>
            <span className="tabular-nums inline-flex items-center gap-1">
              <Clock className="h-3 w-3 opacity-70" />
              {formatRelativeTime(pubDate)}
            </span>
          </>
        )}
      </div>
    );
  };

  const renderItemActions = (item: DigestItem) => {
    const article = hydratedArticles.get(item);
    const isStarred = article?.isStarred ?? false;

    return (
      <div className="flex items-center gap-1.5 flex-shrink-0">
        {article && (
          <button
            type="button"
            onClick={e => void handleToggleStar(e, item)}
            title={isStarred ? '取消星标' : '标记星标'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-hover hover:text-amber-500"
          >
            <Star className={cn('h-3.5 w-3.5', isStarred && 'fill-amber-500 text-amber-500')} />
          </button>
        )}
        {item.link && (
          <a
            href={item.link}
            target="_blank"
            rel="noopener noreferrer"
            title="打开原网页"
            onClick={e => e.stopPropagation()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink-primary"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
        <button
          type="button"
          onClick={e => {
            e.stopPropagation();
            void handleArticleClick(item);
          }}
          className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-surface-rail px-2.5 py-1 text-[11px] font-medium text-ink-primary transition-colors hover:border-editorial-accent/50 hover:bg-editorial-accent-soft hover:text-editorial-accent"
        >
          <span>阅读正文</span>
          <ArrowRight className="h-3 w-3" />
        </button>
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col bg-surface-paper">
      {/* Masthead Header */}
      <header className="border-b border-hairline bg-surface-paper/95 backdrop-blur-sm px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-editorial-accent-soft text-editorial-accent">
            <Newspaper className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-editorial-serif text-xl font-semibold text-ink-primary leading-tight">
                今日简报
              </h2>
              {digest?.model && (
                <span className="rounded-full border border-hairline bg-surface-rail px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                  {digest.aiProviderName ? `${digest.aiProviderName} · ` : ''}{digest.model}
                </span>
              )}
            </div>
            <p className="tabular-nums text-xs text-ink-muted mt-0.5">
              {formatMastheadDate(digest?.date || selectedDate)}
              {digest ? ` · 生成于 ${new Date(digest.generatedAt).toLocaleTimeString()}` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {recentDigests.length > 1 && (
            <div className="inline-flex items-center rounded-lg border border-hairline bg-surface-rail p-0.5">
              {recentDigests.slice(0, 5).map(entry => {
                const active = entry.date === digest?.date;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => {
                      setSelectedDate(entry.date);
                      setImportanceFilter('all');
                      setActiveTheme(null);
                    }}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors tabular-nums',
                      active
                        ? 'bg-surface-elevated text-ink-primary shadow-xs'
                        : 'text-ink-muted hover:text-ink-primary'
                    )}
                  >
                    {formatDigestDateLabel(entry.date, today)}
                  </button>
                );
              })}
            </div>
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleRefresh()}
            disabled={generating}
            className="gap-1.5"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', generating && 'animate-spin')} />
            {generating ? '生成中...' : '刷新简报'}
          </Button>
        </div>
      </header>

      <ScrollArea className="flex-1">
        <div className="mx-auto w-full max-w-5xl px-6 sm:px-8 py-8 space-y-8">
          {error && (
            <div className="rounded-xl border border-red-300/60 bg-red-50/70 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
              {error}
            </div>
          )}

          {loading ? (
            <div className="space-y-6">
              <div className="rounded-2xl border border-hairline bg-surface-rail/60 p-6 space-y-3">
                <div className="h-4 w-32 rounded skeleton-shimmer" />
                <div className="h-4 w-full rounded skeleton-shimmer" />
                <div className="h-4 w-4/5 rounded skeleton-shimmer" />
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="rounded-xl border border-hairline bg-surface-elevated p-5 space-y-2.5">
                    <div className="h-4 w-3/4 rounded skeleton-shimmer" />
                    <div className="h-3.5 w-full rounded skeleton-shimmer" />
                    <div className="h-3 w-32 rounded skeleton-shimmer" />
                  </div>
                ))}
              </div>
            </div>
          ) : digest?.items.length ? (
            <>
              {digest.date === today && !digest.overview && directMatchCount === 0 && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/60 bg-amber-50/70 px-4 py-3 text-xs text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
                  <span>当前为旧版缓存简报，建议重新生成以获取今日总览并精确关联本地原文。</span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleRefresh()}
                    disabled={generating}
                    className="h-7 gap-1.5 text-xs"
                  >
                    <RefreshCw className={cn('h-3 w-3', generating && 'animate-spin')} />
                    {generating ? '生成中...' : '重新生成新版简报'}
                  </Button>
                </div>
              )}

              {/* Executive Overview Card */}
              <section className="rounded-2xl border border-hairline-strong bg-surface-rail/75 p-5 sm:p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-editorial-accent" />
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-primary">
                      今日总览
                    </h3>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-secondary tabular-nums">
                    {typeof stats.sourceCount === 'number' && (
                      <span className="rounded-full border border-hairline bg-surface-elevated px-2.5 py-0.5">
                        扫描 {stats.sourceCount} 篇
                      </span>
                    )}
                    <span className="rounded-full border border-hairline bg-surface-elevated px-2.5 py-0.5">
                      精选 {stats.total} 条
                    </span>
                    {stats.highCount > 0 && (
                      <span className="rounded-full bg-editorial-accent-soft px-2.5 py-0.5 font-medium text-editorial-accent">
                        重要 {stats.highCount} 条
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface-elevated px-2.5 py-0.5">
                      <CheckCircle2 className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                      已读 {stats.readCount}/{stats.total}
                    </span>
                  </div>
                </div>

                {digest.overview && (
                  <p className="text-sm sm:text-[15px] leading-relaxed text-ink-primary">
                    {digest.overview}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-hairline">
                  <div className="inline-flex items-center rounded-lg border border-hairline bg-surface-elevated p-0.5">
                    {([
                      { key: 'all', label: `全部 (${digest.items.length})` },
                      { key: 'high', label: `重要 (${digest.items.filter(i => i.importance === 'high').length})` },
                      { key: 'medium', label: `推荐 (${digest.items.filter(i => i.importance === 'medium').length})` },
                      { key: 'low', label: `一般 (${digest.items.filter(i => i.importance === 'low').length})` },
                    ] as const).map(tab => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => setImportanceFilter(tab.key)}
                        className={cn(
                          'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors tabular-nums',
                          importanceFilter === tab.key
                            ? 'bg-editorial-accent-soft text-editorial-accent'
                            : 'text-ink-muted hover:text-ink-primary'
                        )}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {digest.themes && digest.themes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {digest.themes.map(theme => {
                        const selected = activeTheme === theme;
                        return (
                          <button
                            key={theme}
                            type="button"
                            onClick={() => setActiveTheme(selected ? null : theme)}
                            className={cn(
                              'rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                              selected
                                ? 'border-editorial-accent bg-editorial-accent text-editorial-accent-ink'
                                : 'border-hairline bg-surface-elevated text-ink-secondary hover:border-hairline-strong hover:text-ink-primary'
                            )}
                          >
                            # {theme}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>

              {filteredItems.length === 0 ? (
                <div className="rounded-xl border border-hairline bg-surface-elevated py-12 text-center text-sm text-ink-muted">
                  当前筛选条件下暂无条目
                  <div className="mt-3">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setImportanceFilter('all');
                        setActiveTheme(null);
                      }}
                    >
                      重置筛选
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Tier 1: High Importance Spotlight */}
                  {highItems.length > 0 && (
                    <section className="space-y-3.5">
                      <div className="flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full bg-editorial-accent" />
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-primary">
                          重要必读
                        </h3>
                      </div>

                      <div className="space-y-3.5">
                        {highItems.map((item, idx) => {
                          const resolvedId = hydratedArticles.get(item)?.id || item.articleId;
                          const title = articlePresentation[resolvedId]?.title || item.title;
                          return (
                            <article
                              key={`${item.articleId || 'item'}-${idx}`}
                              onClick={() => void handleArticleClick(item)}
                              className="group cursor-pointer rounded-2xl border border-hairline border-l-[3px] border-l-editorial-accent bg-surface-elevated p-5 sm:p-6 transition-all hover:border-hairline-strong hover:shadow-sm"
                            >
                              <div className="flex items-start gap-4">
                                <span className="hidden sm:inline-flex font-editorial-serif text-2xl font-semibold text-editorial-accent/40 tabular-nums leading-none pt-1 select-none">
                                  {String(idx + 1).padStart(2, '0')}
                                </span>
                                <div className="min-w-0 flex-1 space-y-2.5">
                                  <div className="flex items-center justify-between gap-2 flex-wrap">
                                    {renderItemMeta(item)}
                                    <span className="rounded-full bg-editorial-accent-soft px-2 py-0.5 text-[11px] font-medium text-editorial-accent">
                                      重要
                                    </span>
                                  </div>

                                  <h4 className="font-editorial-serif text-lg sm:text-[19px] font-semibold text-ink-primary group-hover:text-editorial-accent transition-colors leading-snug">
                                    {title}
                                  </h4>

                                  {item.summary && (
                                    <p className="text-sm text-ink-secondary leading-relaxed">
                                      {item.summary}
                                    </p>
                                  )}

                                  {item.reason && (
                                    <p className="rounded-lg bg-surface-rail px-3 py-2 text-xs text-ink-secondary">
                                      <span className="font-semibold text-editorial-accent">关注理由：</span>
                                      {item.reason}
                                    </p>
                                  )}

                                  <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
                                    <div className="flex flex-wrap gap-1.5">
                                      {item.tags?.map(tag => (
                                        <span
                                          key={tag}
                                          className="rounded-full bg-surface-rail px-2 py-0.5 text-[11px] text-ink-muted"
                                        >
                                          {tag}
                                        </span>
                                      ))}
                                    </div>
                                    {renderItemActions(item)}
                                  </div>
                                </div>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {/* Tier 2: Medium Importance 2-column Grid */}
                  {mediumItems.length > 0 && (
                    <section className="space-y-3.5">
                      <div className="flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full bg-amber-500" />
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-primary">
                          推荐阅读
                        </h3>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {mediumItems.map((item, idx) => {
                          const resolvedId = hydratedArticles.get(item)?.id || item.articleId;
                          const title = articlePresentation[resolvedId]?.title || item.title;
                          return (
                            <article
                              key={`${item.articleId || 'item'}-${idx}`}
                              onClick={() => void handleArticleClick(item)}
                              className="group flex cursor-pointer flex-col justify-between rounded-xl border border-hairline bg-surface-elevated p-5 transition-all hover:border-hairline-strong hover:shadow-sm"
                            >
                              <div className="space-y-2.5">
                                <div className="flex items-center justify-between gap-2">
                                  {renderItemMeta(item)}
                                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300 flex-shrink-0">
                                    推荐
                                  </span>
                                </div>

                                <h4 className="font-editorial-serif text-base font-semibold text-ink-primary group-hover:text-editorial-accent transition-colors leading-snug">
                                  {title}
                                </h4>

                                {item.summary && (
                                  <p className="text-xs sm:text-[13px] text-ink-secondary leading-relaxed">
                                    {item.summary}
                                  </p>
                                )}

                                {item.reason && (
                                  <p className="text-xs text-ink-muted leading-relaxed">
                                    <span className="font-medium text-ink-secondary">看点：</span>
                                    {item.reason}
                                  </p>
                                )}
                              </div>

                              <div className="mt-4 flex items-center justify-between gap-2 pt-3 border-t border-hairline">
                                <div className="flex flex-wrap gap-1 min-w-0">
                                  {item.tags?.slice(0, 2).map(tag => (
                                    <span
                                      key={tag}
                                      className="rounded-full bg-surface-rail px-2 py-0.5 text-[10px] text-ink-muted"
                                    >
                                      {tag}
                                    </span>
                                  ))}
                                </div>
                                {renderItemActions(item)}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {/* Tier 3: Low Importance Scannable Briefs */}
                  {lowItems.length > 0 && (
                    <section className="space-y-3.5">
                      <div className="flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full bg-ink-muted" />
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-primary">
                          延伸速览
                        </h3>
                      </div>

                      <div className="rounded-xl border border-hairline bg-surface-elevated divide-y divide-hairline">
                        {lowItems.map((item, idx) => {
                          const resolvedId = hydratedArticles.get(item)?.id || item.articleId;
                          const title = articlePresentation[resolvedId]?.title || item.title;
                          return (
                            <article
                              key={`${item.articleId || 'item'}-${idx}`}
                              onClick={() => void handleArticleClick(item)}
                              className="group flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-4 cursor-pointer transition-colors hover:bg-surface-hover/50"
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  {renderItemMeta(item)}
                                </div>
                                <h4 className="font-editorial-serif text-[15px] font-semibold text-ink-primary group-hover:text-editorial-accent transition-colors leading-snug">
                                  {title}
                                </h4>
                                {item.summary && (
                                  <p className="text-xs text-ink-secondary leading-relaxed">
                                    {item.summary}
                                  </p>
                                )}
                              </div>
                              {renderItemActions(item)}
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  )}
                </>
              )}
            </>
          ) : (
            !error && (
              <div className="rounded-2xl border border-hairline bg-surface-elevated px-6 py-16 text-center max-w-lg mx-auto">
                <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-editorial-accent-soft text-editorial-accent">
                  <BookOpen className="h-5 w-5" />
                </div>
                {!settings?.enableAI ? (
                  <>
                    <p className="font-editorial-serif text-lg font-medium text-ink-primary">
                      启用 AI 服务即可自动生成今日简报
                    </p>
                    <p className="text-xs text-ink-muted mt-1.5 leading-relaxed">
                      配置任意 OpenAI 兼容端点后，系统将每天自动筛选过去 24 小时的重要文章并提炼趋势总览。
                    </p>
                    <div className="mt-5">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          window.open(chrome.runtime?.getURL?.('options.html#ai-services'), '_blank')
                        }
                        className="gap-1.5"
                      >
                        <Settings className="h-3.5 w-3.5" />
                        前往配置 AI 服务
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="font-editorial-serif text-lg font-medium text-ink-primary">
                      暂无今日简报
                    </p>
                    <p className="text-xs text-ink-muted mt-1.5 leading-relaxed">
                      系统会在后台或打开阅读器时自动为你生成今日简报，你也可以立即手动提炼过去 24 小时的重要文章。
                    </p>
                    <div className="mt-5">
                      <Button
                        variant="default"
                        size="sm"
                        onClick={() => void handleRefresh()}
                        disabled={generating}
                        className="gap-1.5"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        {generating ? '生成中...' : '立即生成今日简报'}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )
          )}
        </div>
      </ScrollArea>
    </div>
  );
};
