import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { Rss, Settings, ExternalLink, RefreshCw, Check, BookOpen, Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/lib/use-theme';
import { Button } from '@/components/ui/Button';
import { FeedIcon } from '@/components/ui/FeedIcon';
import {
  db,
  getPopupUnreadArticles,
  getSettings,
  markArticleAsRead,
  POPUP_RECENT_SCAN_ARTICLES,
  POPUP_RECENT_TIME_WINDOW_DAYS,
} from '@/lib/storage/db';
import type { Article } from '@/types';
import { cn, formatRelativeTime } from '@/lib/utils';
import { updateUnreadBadge } from '@/lib/chrome/badge';
import { collectTorrents, downloadTorrent } from '@/lib/chrome/torrent';
import '@/lib/i18n';
import '@/index.css';

const Popup: React.FC = () => {
  useTheme();
  const { t } = useTranslation();
  const [unreadCount, setUnreadCount] = useState(0);
  const [recentUnread, setRecentUnread] = useState<Article[]>([]);
  const [feedMeta, setFeedMeta] = useState<Record<string, { title: string; favicon?: string }>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [translatedTitles, setTranslatedTitles] = useState<Record<string, string>>({});
  const [downloadsEnabled, setDownloadsEnabled] = useState(false);

  const loadData = async (showSpinner = false) => {
    if (showSpinner) setLoading(true);

    const settings = await getSettings();
    setDownloadsEnabled(settings.experimentalDownloads === true);
    const mode = settings.popupUnreadMode ?? 'all';
    const recentCount = settings.popupRecentCount ?? POPUP_RECENT_SCAN_ARTICLES;
    const recentDays = settings.popupRecentDays ?? POPUP_RECENT_TIME_WINDOW_DAYS;

    const [feeds, articles] = await Promise.all([
      db.feeds.toArray(),
      // 「全部」不截断；按篇数扫描数量、按时间回溯天数均由设置决定
      getPopupUnreadArticles(
        mode === 'count' ? recentCount : Number.MAX_SAFE_INTEGER,
        mode,
        recentCount,
        recentDays
      ),
    ]);

    const titleArtifacts =
      articles.length > 0
        ? await db.articleArtifacts
            .where('articleId')
            .anyOf(articles.map(article => article.id))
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

    const map: Record<string, { title: string; favicon?: string }> = {};
    feeds.forEach(feed => {
      map[feed.id] = { title: feed.title || feed.url, favicon: feed.favicon };
    });

    setFeedMeta(map);
    setUnreadCount(feeds.reduce((sum, feed) => sum + (feed.unreadCount || 0), 0));
    setRecentUnread(articles);
    setLoading(false);
  };

  useEffect(() => {
    loadData(true).catch(error => console.error('Failed to load popup data:', error));
  }, []);

  const handleOpenMain = (articleId?: string) => {
    const url = articleId
      ? `index.html#article=${encodeURIComponent(articleId)}`
      : 'index.html';
    chrome.tabs.create({ url });
  };

  const handleOpenOptions = () => {
    chrome.runtime.openOptionsPage();
  };

  // Pass force: true so manual popup refresh always fetches feeds immediately
  const handleRefreshAll = () => {
    if (refreshing) return;
    setRefreshing(true);
    chrome.runtime.sendMessage({ type: 'UPDATE_ALL_FEEDS', force: true }, async () => {
      setRefreshing(false);
      if (chrome.runtime.lastError) {
        console.error(chrome.runtime.lastError.message);
      }
      await loadData();
      await updateUnreadBadge();
    });
  };

  const handleOpenInReader = async (article: Article) => {
    handleOpenMain(article.id);
    await markArticleAsRead(article.id);
    await updateUnreadBadge();
    await loadData();
  };

  const handleOpenExternal = async (e: React.MouseEvent, article: Article) => {
    e.stopPropagation();
    if (article.link) {
      chrome.tabs.create({ url: article.link });
    }
    await markArticleAsRead(article.id);
    await updateUnreadBadge();
    await loadData();
  };

  const handleMarkReadOnly = async (e: React.MouseEvent, article: Article) => {
    e.stopPropagation();
    await markArticleAsRead(article.id);
    await updateUnreadBadge();
    await loadData();
  };

  return (
    <div className="flex h-full w-full flex-col gap-3 bg-surface-paper p-3.5 text-ink-primary">
      {/* Masthead */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-editorial-accent text-editorial-accent-ink shadow-xs">
            <Rss className="h-4.5 w-4.5" />
          </div>
          <div>
            <h1 className="font-editorial-serif text-base font-semibold leading-tight text-ink-primary">
              {t('popup.title')}
            </h1>
            <p className="text-[11px] text-ink-muted">{t('popup.subtitle')}</p>
          </div>
        </div>

        <span className="tabular-nums inline-flex items-center rounded-full bg-editorial-accent-soft px-2.5 py-0.5 text-xs font-semibold text-editorial-accent">
          {t('popup.unreadBadge', { count: unreadCount })}
        </span>
      </div>

      {/* Action Bar */}
      <div className="grid grid-cols-3 gap-2">
        <Button
          variant="default"
          size="sm"
          className="justify-center gap-1.5"
          onClick={() => handleOpenMain()}
        >
          <BookOpen className="h-3.5 w-3.5" />
          {t('popup.openMain')}
        </Button>

        <Button
          variant="outline"
          size="sm"
          className="justify-center gap-1.5"
          onClick={handleRefreshAll}
          disabled={refreshing}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
          {t('popup.refresh')}
        </Button>

        <Button
          variant="outline"
          size="sm"
          className="justify-center gap-1.5"
          onClick={handleOpenOptions}
        >
          <Settings className="h-3.5 w-3.5" />
          {t('popup.settings')}
        </Button>
      </div>

      {/* Recent Unread Stream */}
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden rounded-xl border border-hairline bg-surface-list">
        <div className="border-b border-hairline px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
          {t('popup.recentUnread')}
        </div>
        <div className="flex-1 overflow-y-auto p-1.5 min-h-0 editorial-scroll">
          {loading ? (
            <div className="space-y-2 p-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="space-y-1.5">
                  <div className="h-3 w-24 rounded skeleton-shimmer" />
                  <div className="h-4 w-full rounded skeleton-shimmer" />
                </div>
              ))}
            </div>
          ) : recentUnread.length === 0 ? (
            <p className="py-12 text-center text-xs text-ink-muted">{t('popup.empty')}</p>
          ) : (
            <div className="space-y-1">
              {recentUnread.map(article => {
                const feed = feedMeta[article.feedId];
                return (
                  <div
                    key={article.id}
                    onClick={() => void handleOpenInReader(article)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void handleOpenInReader(article);
                      }
                    }}
                    className="group w-full rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer hover:bg-surface-hover"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                      <div className="min-w-0 flex items-center gap-1.5">
                        <FeedIcon
                          favicon={feed?.favicon}
                          title={feed?.title || 'RSS'}
                          size="xs"
                        />
                        <span className="truncate font-medium text-ink-secondary">
                          {feed?.title || 'RSS'}
                        </span>
                      </div>
                      <span className="tabular-nums flex-shrink-0 group-hover:hidden">
                        {formatRelativeTime(article.pubDate)}
                      </span>
                      <div className="hidden group-hover:flex items-center gap-1 flex-shrink-0">
                        {downloadsEnabled &&
                          collectTorrents(article).length > 0 && (
                            <button
                              type="button"
                              title={t('articleReader.downloadAttachment')}
                              onClick={e => {
                                e.stopPropagation();
                                const torrent = collectTorrents(article)[0];
                                if (torrent) downloadTorrent(torrent.url, torrent.title || article.title);
                              }}
                              className="rounded p-0.5 text-ink-muted hover:bg-surface-elevated hover:text-editorial-accent"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </button>
                          )}
                        <button
                          type="button"
                          title={t('popup.markRead')}
                          onClick={e => void handleMarkReadOnly(e, article)}
                          className="rounded p-0.5 text-ink-muted hover:bg-surface-elevated hover:text-editorial-accent"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        {article.link && (
                          <button
                            type="button"
                            title={t('popup.openOriginal')}
                            onClick={e => void handleOpenExternal(e, article)}
                            className="rounded p-0.5 text-ink-muted hover:bg-surface-elevated hover:text-ink-primary"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-ink-primary">
                      {translatedTitles[article.id] || article.title || 'Untitled'}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Popup />
  </React.StrictMode>
);
