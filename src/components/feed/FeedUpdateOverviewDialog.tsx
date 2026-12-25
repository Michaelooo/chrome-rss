import { normalizeFeedUrlForCompare } from '@/lib/fetcher/feed-discovery';
import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AlertCircle, ChevronRight, History, Search, X } from 'lucide-react';
import { FeedIcon } from '@/components/ui/FeedIcon';
import { QuickTip, QuickTipProvider } from '@/components/ui/QuickTip';
import { cn } from '@/lib/utils';
import { useTranslation } from 'react-i18next';
import { getAllFeeds, getAllFolders, getLatestArticleTimes } from '@/lib/storage/db';
import { folderPath } from '@/lib/utils/folder-tree';
import { formatFeedUpdateAge } from '@/lib/utils/feed-update';
import type { Feed, Folder } from '@/types';

interface FeedUpdateOverviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (feedId: string) => void;
}

interface Row {
  /** 同一地址的订阅源合并，点击后打开最近有文章的那个。 */
  feedId: string;
  count: number;
  favicon?: string;
  title: string;
  url: string;
  folderLabels: string[];
  latestPubDate?: number;
  status: Feed['lastFetchStatus'];
  lastError?: string;
}

export const FeedUpdateOverviewDialog: React.FC<FeedUpdateOverviewDialogProps> = ({
  open,
  onOpenChange,
  onSelect,
}) => {
  const { t } = useTranslation();
  const [rows, setRows] = useState<Row[]>([]);
  const previousFocus = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const unknownFolder = t('feedUpdate.folderUnknown');
  const unfiled = t('feedUpdate.unfiled');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setErrorsOnly(false);
      return;
    }
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setFailed(false);
      try {
        const [feeds, folders, latestTimes] = await Promise.all([
          getAllFeeds(),
          getAllFolders(),
          getLatestArticleTimes(),
        ]);
        if (cancelled) return;

        const folderById = new Map<string, Folder>(folders.map(folder => [folder.id, folder]));

        // 同一 URL 只保留一行：用户可能把同一个源建到不同文件夹里
        const byUrl = new Map<string, Row>();
        for (const feed of feeds) {
          const folderLabel = feed.folderId
            ? folderById.has(feed.folderId)
              ? folderPath(folders, feed.folderId)
              : unknownFolder
            : unfiled;

          const key = normalizeFeedUrlForCompare(feed.url);
          const existing = byUrl.get(key);
          if (existing) {
            existing.count += 1;
            const latest = latestTimes.get(feed.id);
            if (latest !== undefined && (existing.latestPubDate ?? 0) < latest) {
              existing.latestPubDate = latest;
              existing.feedId = feed.id;
              existing.title = feed.title || feed.url;
              existing.favicon = feed.favicon;
            }
            if (feed.lastFetchStatus === 'error') {
              existing.status = 'error';
              existing.lastError = feed.lastFetchError;
            }
            if (!existing.folderLabels.includes(folderLabel)) {
              existing.folderLabels.push(folderLabel);
            }
            continue;
          }

          byUrl.set(key, {
            feedId: feed.id,
            count: 1,
            favicon: feed.favicon,
            title: feed.title || feed.url,
            url: feed.url,
            folderLabels: [folderLabel],
            latestPubDate: latestTimes.get(feed.id),
            status: feed.lastFetchStatus,
            lastError: feed.lastFetchError,
          });
        }

        const merged = [...byUrl.values()];
        // 最近更新的排前面；从未更新的排最后
        merged.sort((a, b) => (b.latestPubDate ?? 0) - (a.latestPubDate ?? 0));
        setRows(merged);
      } catch (error) {
        console.error('Failed to load feed update overview:', error);
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [open, unknownFolder, unfiled]);

  const search = query.trim().toLowerCase();
  const errorCount = rows.filter(row => row.status === 'error').length;
  const visible = rows.filter(row =>
    (!errorsOnly || row.status === 'error') &&
    (!search || [row.title, row.url, ...row.folderLabels].some(text => text.toLowerCase().includes(search)))
  );

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [query, errorsOnly]);

  const select = (row: Row) => {
    onOpenChange(false);
    onSelect(row.feedId);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[2px]" />
        <Dialog.Content
          className="fixed left-1/2 top-[max(14dvh,calc(50dvh-14rem))] z-50 flex max-h-[min(72dvh,28rem)] w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-hairline-strong bg-surface-paper text-ink-primary shadow-2xl focus:outline-none"
          onOpenAutoFocus={event => {
            event.preventDefault();
            previousFocus.current = document.activeElement as HTMLElement;
            inputRef.current?.focus();
          }}
          onCloseAutoFocus={event => {
            event.preventDefault();
            previousFocus.current?.focus({ preventScroll: true });
          }}
        >
          <div className="shrink-0 space-y-3 border-b border-hairline px-4 pb-3 pt-4">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-editorial-accent" aria-hidden="true" />
              <Dialog.Title className="text-base font-semibold">{t('feedUpdate.title')}</Dialog.Title>
              <Dialog.Description className="sr-only">{t('feedUpdate.desc')}</Dialog.Description>
              {!loading && !failed && (
                <span className="text-xs tabular-nums text-ink-muted" aria-live="polite">
                  {visible.length === rows.length ? rows.length : [visible.length, rows.length].join(' / ')}
                </span>
              )}
              <QuickTipProvider>
                <QuickTip label={t('common.close')}>
                  <Dialog.Close className="-mr-1 ml-auto rounded-md p-1 text-ink-muted hover:bg-surface-hover hover:text-ink-primary focus-visible:outline-editorial-accent">
                    <X className="h-4 w-4" />
                  </Dialog.Close>
                </QuickTip>
              </QuickTipProvider>
            </div>
            <div className="flex items-center gap-2">
              <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-hairline bg-surface-rail px-2.5 focus-within:border-hairline-strong focus-within:bg-surface-elevated">
                <Search className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                <input
                  ref={inputRef}
                  type="search"
                  aria-label={t('feedUpdate.search')}
                  placeholder={t('feedUpdate.search')}
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-ink-primary outline-none placeholder:text-ink-muted"
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  onKeyDown={event => {
                    if (event.nativeEvent.isComposing || !visible.length) return;
                    if (event.key === 'Enter') select(visible[0]);
                    if (event.key === 'ArrowDown') {
                      event.preventDefault();
                      listRef.current?.querySelector('button')?.focus();
                    }
                  }}
                />
              </label>
              <button
                type="button"
                aria-pressed={errorsOnly}
                disabled={!errorCount && !errorsOnly}
                onClick={() => setErrorsOnly(current => !current)}
                className={cn(
                  'flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium tabular-nums focus-visible:outline-editorial-accent disabled:opacity-50',
                  errorsOnly
                    ? 'border-editorial-accent bg-editorial-accent-soft text-editorial-accent'
                    : 'border-hairline text-ink-secondary enabled:hover:bg-surface-hover'
                )}
              >
                <AlertCircle className={cn('h-3.5 w-3.5', errorCount > 0 && 'text-editorial-accent')} />
                {t('feedUpdate.errors')} {errorCount}
              </button>
            </div>
          </div>

          {loading || failed || !visible.length ? (
            <p role="status" className="px-4 py-10 text-center text-sm text-ink-muted">
              {loading ? t('common.loading') : failed ? t('feedUpdate.loadFailed')
                : rows.length ? t('feedUpdate.noResults') : t('feedUpdate.empty')}
            </p>
          ) : (
            <ul
              ref={listRef}
              className="editorial-scroll min-h-0 overflow-y-auto overscroll-contain p-1.5"
              onKeyDown={event => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                const item = (event.target as HTMLElement).closest('li');
                const up = event.key === 'ArrowUp';
                const next = up ? item?.previousElementSibling : item?.nextElementSibling;
                if (next) next.querySelector('button')?.focus();
                else if (up) inputRef.current?.focus();
              }}
            >
              {visible.map(row => {
                const error = row.status === 'error' && row.lastError;
                const button = (
                  <button
                    type="button"
                    onClick={() => select(row)}
                    className="group flex w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-hover focus-visible:bg-editorial-accent-soft focus-visible:outline-none"
                  >
                    <FeedIcon favicon={row.favicon} title={row.title} size="md" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-[13px] font-medium leading-5" title={error ? undefined : row.url}>
                        <span className="truncate">{row.title}</span>
                        {row.count > 1 && <span className="text-xs text-ink-muted">×{row.count}</span>}
                      </span>
                      <span className="flex items-center gap-1.5 text-[11px] leading-4 text-ink-muted">
                        {row.status === 'error' ? (
                          <span className="shrink-0 text-editorial-accent">{t('feedUpdate.statusError')}</span>
                        ) : row.status === 'pending' ? (
                          <span className="shrink-0">{t('feedUpdate.statusPending')}</span>
                        ) : (
                          <span className="sr-only">{t('feedUpdate.statusOk')}</span>
                        )}
                        <span className="truncate" title={error ? undefined : row.folderLabels.join(' · ')}>
                          {row.folderLabels.join(' · ')}
                        </span>
                      </span>
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-ink-secondary">
                      {formatFeedUpdateAge(row.latestPubDate, t)}
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-muted opacity-40 group-hover:text-editorial-accent group-hover:opacity-100" />
                  </button>
                );
                return (
                  <li key={row.url}>
                    {error ? (
                      <QuickTipProvider>
                        <QuickTip label={error} describe>{button}</QuickTip>
                      </QuickTipProvider>
                    ) : button}
                  </li>
                );
              })}
            </ul>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
