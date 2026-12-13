import React, { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAllFeeds, getAllFolders, getLatestArticleTimes } from '@/lib/storage/db';
import { folderPath } from '@/lib/utils/folder-tree';
import { formatFeedUpdateAge } from '@/lib/utils/feed-update';
import type { Feed, Folder } from '@/types';

interface FeedUpdateOverviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface Row {
  /** 同一 URL 的多个订阅源合并成一行，这里存它们的 id */
  feedIds: string[];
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
}) => {
  const { t } = useTranslation();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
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
              : t('feedUpdate.folderUnknown')
            : t('feedUpdate.unfiled');

          const key = feed.url;
          const existing = byUrl.get(key);
          if (existing) {
            existing.feedIds.push(feed.id);
            if (!existing.folderLabels.includes(folderLabel)) {
              existing.folderLabels.push(folderLabel);
            }
            continue;
          }

          byUrl.set(key, {
            feedIds: [feed.id],
            title: feed.title || feed.url,
            url: feed.url,
            folderLabels: [folderLabel],
            latestPubDate: latestTimes.get(feed.id),
            status: feed.lastFetchStatus,
            lastError: feed.lastFetchError,
          });
        }

        // 合并后取组内最新时间与「最不健康」的状态
        const merged = Array.from(byUrl.values()).map(row => {
          const times = row.feedIds
            .map(id => latestTimes.get(id))
            .filter((value): value is number => typeof value === 'number');
          const errorFeed = feeds.find(
            feed => row.feedIds.includes(feed.id) && feed.lastFetchStatus === 'error'
          );
          return {
            ...row,
            latestPubDate: times.length > 0 ? Math.max(...times) : undefined,
            status: errorFeed ? 'error' : row.status,
            lastError: errorFeed?.lastFetchError ?? row.lastError,
          };
        });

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
  }, [open, t]);

  const header = useMemo(
    () => (
      <div className="grid grid-cols-[1fr_100px_110px_80px] gap-3 border-b border-gray-200 px-4 py-2 text-xs font-medium text-gray-500 dark:border-gray-800 dark:text-gray-400">
        <span>{t('feedUpdate.columnTitle')}</span>
        <span className="text-right">{t('feedUpdate.columnLatest')}</span>
        <span className="text-center">{t('feedUpdate.columnStatus')}</span>
        <span className="truncate">{t('feedUpdate.columnFolder')}</span>
      </div>
    ),
    [t]
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[80vh] w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg bg-white shadow-xl dark:bg-gray-900">
          <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3 dark:border-gray-800">
            <div>
              <Dialog.Title className="text-base font-semibold text-gray-900 dark:text-gray-100">
                {t('feedUpdate.title')}
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                {t('feedUpdate.desc')}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
                <X className="h-5 w-5" />
              </button>
            </Dialog.Close>
          </div>

          {loading ? (
            <div className="flex flex-1 items-center justify-center py-16 text-sm text-gray-500">
              {t('common.loading')}
            </div>
          ) : failed ? (
            <div className="flex flex-1 items-center justify-center py-16 text-sm text-red-600 dark:text-red-400">
              {t('feedUpdate.loadFailed')}
            </div>
          ) : rows.length === 0 ? (
            <div className="flex flex-1 items-center justify-center py-16 text-sm text-gray-500">
              {t('feedUpdate.empty')}
            </div>
          ) : (
            <>
              {header}
              <div className="flex-1 overflow-y-auto">
                {rows.map(row => (
                  <div
                    key={row.url}
                    className="grid grid-cols-[1fr_100px_110px_80px] items-center gap-3 border-b border-gray-100 px-4 py-2 text-sm last:border-b-0 dark:border-gray-800/60"
                    title={row.url}
                  >
                    <span className="min-w-0 truncate text-gray-800 dark:text-gray-200">
                      {row.title}
                      {row.feedIds.length > 1 && (
                        <span className="ml-1.5 rounded bg-gray-100 px-1 text-[10px] text-gray-500 dark:bg-gray-800 dark:text-gray-400">
                          ×{row.feedIds.length}
                        </span>
                      )}
                    </span>
                    <span className="text-right text-xs tabular-nums text-gray-600 dark:text-gray-400">
                      {formatFeedUpdateAge(row.latestPubDate, t)}
                    </span>
                    <span className="text-center text-xs">
                      {row.status === 'error' ? (
                        <span
                          className="rounded bg-red-50 px-1.5 py-0.5 text-red-600 dark:bg-red-900/30 dark:text-red-400"
                          title={row.lastError || undefined}
                        >
                          {t('feedUpdate.statusError')}
                        </span>
                      ) : row.status === 'pending' ? (
                        <span className="rounded bg-gray-100 px-1.5 py-0.5 text-gray-500 dark:bg-gray-800 dark:text-gray-400">
                          {t('feedUpdate.statusPending')}
                        </span>
                      ) : (
                        <span className="rounded bg-green-50 px-1.5 py-0.5 text-green-600 dark:bg-green-900/30 dark:text-green-400">
                          {t('feedUpdate.statusOk')}
                        </span>
                      )}
                    </span>
                    <span
                      className="min-w-0 truncate text-xs text-gray-500 dark:text-gray-400"
                      title={row.folderLabels.join(' / ')}
                    >
                      {row.folderLabels.join(' / ')}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
