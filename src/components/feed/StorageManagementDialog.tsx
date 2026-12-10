import React, { useState, useEffect, useMemo, useCallback } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { HardDrive, Trash2, Calendar, Star, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { showToast } from '@/components/ui/Toast';
import { db, deleteOldArticles, getStorageSummary } from '@/lib/storage/db';
import { updateUnreadBadge } from '@/lib/chrome/badge';

interface StorageInfo {
  totalArticles: number;
  starredArticles: number;
  estimatedSize: string;
  oldestArticle?: Date;
  newestArticle?: Date;
}

interface CleanupOption {
  label: string;
  days: number;
  description: string;
}

interface StorageManagementDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCompleted?: () => void;
}

const CLEANUP_DAYS = [30, 90, 180, 365];

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

export const StorageManagementDialog: React.FC<StorageManagementDialogProps> = ({
  open,
  onOpenChange,
  onCompleted,
}) => {
  const { t } = useTranslation();
  const cleanupOptions = useMemo<CleanupOption[]>(
    () => [
      { days: 30, label: t('storage.cleanup30Label'), description: t('storage.cleanup30Desc') },
      { days: 90, label: t('storage.cleanup90Label'), description: t('storage.cleanup90Desc') },
      { days: 180, label: t('storage.cleanup180Label'), description: t('storage.cleanup180Desc') },
      { days: 365, label: t('storage.cleanup365Label'), description: t('storage.cleanup365Desc') },
    ],
    [t]
  );

  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [cleanupLoading, setCleanupLoading] = useState<number | null>(null);
  const [keepUnread, setKeepUnread] = useState(true);
  const [pendingCleanupDays, setPendingCleanupDays] = useState<number | null>(null);
  const [periodCounts, setPeriodCounts] = useState<Record<number, number>>({});

  const fetchStorageInfo = useCallback(async () => {
    try {
      setLoading(true);
      const summary = await getStorageSummary();
      setStorageInfo({
        totalArticles: summary.totalArticles,
        starredArticles: summary.starredArticles,
        estimatedSize: formatBytes(summary.estimatedBytes),
        oldestArticle: summary.oldestPubDate ? new Date(summary.oldestPubDate) : undefined,
        newestArticle: summary.newestPubDate ? new Date(summary.newestPubDate) : undefined,
      });
    } catch (error) {
      console.error('获取存储信息失败:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchPeriodCounts = useCallback(async (preserveUnread: boolean) => {
    const results = await Promise.all(
      CLEANUP_DAYS.map(async days => {
        try {
          const cutoffDate = Date.now() - days * 24 * 60 * 60 * 1000;
          const count = await db.articles
            .where('pubDate')
            .below(cutoffDate)
            .and(article => !article.isStarred && (!preserveUnread || article.isRead === true))
            .count();
          return { days, count };
        } catch {
          return { days, count: 0 };
        }
      })
    );
    const counts: Record<number, number> = {};
    results.forEach(({ days, count }) => {
      counts[days] = count;
    });
    setPeriodCounts(counts);
  }, []);

  useEffect(() => {
    if (open) {
      void fetchStorageInfo();
      void fetchPeriodCounts(keepUnread);
    }
  }, [open, keepUnread, fetchStorageInfo, fetchPeriodCounts]);

  const executeCleanup = async () => {
    if (pendingCleanupDays === null) return;
    const days = pendingCleanupDays;
    setPendingCleanupDays(null);

    try {
      setCleanupLoading(days);
      const deletedCount = await deleteOldArticles(days, { keepUnread });
      await updateUnreadBadge();
      showToast({
        title: t('storage.cleanupSuccess', { count: deletedCount }),
        variant: 'success',
      });
      await Promise.all([fetchStorageInfo(), fetchPeriodCounts(keepUnread)]);
      onCompleted?.();
    } catch (error) {
      console.error('清理数据失败:', error);
      showToast({ title: t('storage.cleanupFailed'), variant: 'error' });
    } finally {
      setCleanupLoading(null);
    }
  };

  return (
    <>
      <Dialog.Root open={open} onOpenChange={onOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 bg-black/45 backdrop-blur-[2px] z-50" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-2xl max-h-[86vh] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-hairline-strong bg-surface-elevated shadow-2xl editorial-scroll focus:outline-none">
            <div className="flex items-center gap-3 px-6 py-4 border-b border-hairline">
              <HardDrive className="w-5 h-5 text-editorial-accent" />
              <Dialog.Title className="text-base font-semibold text-ink-primary">
                {t('storage.title')}
              </Dialog.Title>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={t('common.close')}
                  className="ml-auto rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>
            <Dialog.Description className="sr-only">{t('storage.title')}</Dialog.Description>

            <div className="p-6 space-y-6">
              {/* Storage summary */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-hairline bg-surface-rail/60 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs text-ink-muted mb-1">
                    <Calendar className="w-3.5 h-3.5" />
                    <span>{t('storage.totalArticles')}</span>
                  </div>
                  <div className="tabular-nums text-xl font-semibold text-ink-primary">
                    {loading ? '—' : storageInfo?.totalArticles?.toLocaleString()}
                  </div>
                </div>

                <div className="rounded-xl border border-hairline bg-surface-rail/60 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs text-ink-muted mb-1">
                    <Star className="w-3.5 h-3.5 text-amber-500" />
                    <span>{t('storage.starredArticles')}</span>
                  </div>
                  <div className="tabular-nums text-xl font-semibold text-ink-primary">
                    {loading ? '—' : storageInfo?.starredArticles?.toLocaleString()}
                  </div>
                </div>

                <div className="rounded-xl border border-hairline bg-surface-rail/60 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs text-ink-muted mb-1">
                    <HardDrive className="w-3.5 h-3.5" />
                    <span>{t('storage.estimatedSize')}</span>
                  </div>
                  <div className="tabular-nums text-xl font-semibold text-ink-primary">
                    {loading ? '—' : storageInfo?.estimatedSize}
                  </div>
                </div>

                <div className="rounded-xl border border-hairline bg-surface-rail/60 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs text-ink-muted mb-1">
                    <Calendar className="w-3.5 h-3.5" />
                    <span>{t('storage.dataRange')}</span>
                  </div>
                  <div className="tabular-nums text-xs font-medium text-ink-primary leading-snug">
                    {loading
                      ? '—'
                      : storageInfo?.oldestArticle && storageInfo?.newestArticle
                        ? `${storageInfo.oldestArticle.toLocaleDateString()} – ${storageInfo.newestArticle.toLocaleDateString()}`
                        : t('storage.noData')}
                  </div>
                </div>
              </div>

              {/* Cleanup controls */}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <h3 className="text-sm font-semibold text-ink-primary">
                    {t('storage.cleanupTitle')}
                  </h3>
                  <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={keepUnread}
                      onChange={e => setKeepUnread(e.target.checked)}
                      className="h-3.5 w-3.5 rounded"
                    />
                    <span>{t('storage.keepUnreadLabel')}</span>
                  </label>
                </div>

                <div className="space-y-2.5">
                  {cleanupOptions.map(option => (
                    <div
                      key={option.days}
                      className="flex items-center justify-between rounded-xl border border-hairline bg-surface-rail/40 px-4 py-3"
                    >
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium text-ink-primary">{option.label}</div>
                        <div className="text-xs text-ink-muted">{option.description}</div>
                        {periodCounts[option.days] !== undefined && (
                          <div className="tabular-nums text-[11px] text-ink-secondary mt-1">
                            {t('storage.cleanupPeriod', {
                              count: periodCounts[option.days].toLocaleString(),
                            })}
                          </div>
                        )}
                      </div>
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={() => setPendingCleanupDays(option.days)}
                        disabled={cleanupLoading === option.days || periodCounts[option.days] === 0}
                        className="ml-4 gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {cleanupLoading === option.days ? t('storage.cleaning') : t('storage.clean')}
                      </Button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-hairline bg-surface-rail/50 p-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-ink-secondary mb-2">
                  {t('storage.notes')}
                </h4>
                <ul className="text-xs text-ink-muted space-y-1">
                  <li>• {t('storage.note1')}</li>
                  <li>• {t('storage.note2')}</li>
                  <li>• {t('storage.note3')}</li>
                  <li>• {t('storage.note4')}</li>
                </ul>
              </div>
            </div>

            <div className="flex justify-end gap-2.5 px-6 py-4 border-t border-hairline">
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                {t('storage.close')}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  void fetchStorageInfo();
                  void fetchPeriodCounts(keepUnread);
                }}
                disabled={loading}
              >
                {loading ? t('storage.refreshing') : t('storage.refreshInfo')}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmDialog
        open={pendingCleanupDays !== null}
        onOpenChange={open => !open && setPendingCleanupDays(null)}
        title={t('storage.cleanupTitle')}
        description={
          pendingCleanupDays !== null
            ? t('storage.confirmCleanup', { days: pendingCleanupDays })
            : ''
        }
        confirmLabel={t('storage.clean')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={executeCleanup}
      />
    </>
  );
};
