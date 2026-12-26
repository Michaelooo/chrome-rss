import { normalizeFeedUrlForCompare } from '@/lib/fetcher/feed-discovery';
import React, { useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Upload, Download, X, FileText, Sparkles, UserCheck, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { showToast } from '@/components/ui/Toast';
import {
  addFolder,
  getAllFolders,
  getAllFeeds,
} from '@/lib/storage/db';
import { feedFetcher } from '@/lib/fetcher/feed-fetcher';
import {
  parseOpmlWithStructure,
  generateOpml,
  type OpmlFeedEntry,
  type OpmlFolder,
} from '@/lib/opml';
import { updateUnreadBadge } from '@/lib/chrome/badge';
import { getLocalDateString } from '@/lib/utils';

interface ImportExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCompleted?: () => void;
}

interface ImportStats {
  imported: number;
  skipped: number;
  failed: number;
}

const IMPORT_CONCURRENCY = 4;

export const ImportExportDialog: React.FC<ImportExportDialogProps> = ({
  open,
  onOpenChange,
  onCompleted,
}) => {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ completed: number; total: number } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [importStats, setImportStats] = useState<ImportStats | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const runImport = async (text: string): Promise<ImportStats> => {
    const result = parseOpmlWithStructure(text);
    const countFolderFeeds = (folders: typeof result.rootFolders): number =>
      folders.reduce(
        (sum, folder) => sum + folder.feeds.length + countFolderFeeds(folder.children),
        0
      );
    const totalFeeds = result.rootFeeds.length + countFolderFeeds(result.rootFolders);
    if (totalFeeds === 0) {
      throw new Error(t('importExport.noValidFeeds'));
    }

    // 按「父级 + 名称」复用已有文件夹，嵌套层级不会因为同名而被压平
    const existingFolders = await getAllFolders();
    const folderByName = new Map(
      existingFolders.map(folder => [
        `${folder.parentId ?? 'root'}\u0000${folder.name.trim().toLowerCase()}`,
        folder.id,
      ])
    );
    const siblingOrder = new Map<string, number>();
    for (const folder of existingFolders) {
      const key = folder.parentId ?? 'root';
      siblingOrder.set(key, Math.max(siblingOrder.get(key) ?? 0, (folder.order ?? 0) + 1));
    }

    const tasks: Array<{ entry: OpmlFeedEntry; folderId?: string }> = [];

    const ensureFolder = async (
      folder: OpmlFolder,
      parentId?: string
    ): Promise<string> => {
      const key = `${parentId ?? 'root'}\u0000${folder.name.trim().toLowerCase()}`;
      const existingId = folderByName.get(key);
      if (existingId) {
        for (const entry of folder.feeds) {
          tasks.push({ entry, folderId: existingId });
        }
        for (const child of folder.children) {
          await ensureFolder(child, existingId);
        }
        return existingId;
      }

      const orderKey = parentId ?? 'root';
      const order = siblingOrder.get(orderKey) ?? 0;
      siblingOrder.set(orderKey, order + 1);
      const folderId = await addFolder({
        name: folder.name.trim(),
        parentId,
        order,
        isExpanded: true,
      });
      folderByName.set(key, folderId);
      for (const entry of folder.feeds) {
        tasks.push({ entry, folderId });
      }
      for (const child of folder.children) {
        await ensureFolder(child, folderId);
      }
      return folderId;
    };

    for (const folder of result.rootFolders) {
      await ensureFolder(folder);
    }
    for (const entry of result.rootFeeds) {
      tasks.push({ entry });
    }

    const known = new Set((await getAllFeeds()).map(feed => normalizeFeedUrlForCompare(feed.url)));
    // 以导入开始时刻为基准，按 OPML 文档顺序递增，保证导入顺序与导出顺序一致，
    // 同时排在已有订阅源之后，不打断现有排序。
    const importBaseOrder = Date.now();
    let imported = 0;
    let skipped = 0;
    let failed = 0;
    let completed = 0;
    let cursor = 0;

    setImportProgress({ completed: 0, total: tasks.length });

    async function worker() {
      while (cursor < tasks.length) {
        const index = cursor++;
        const { entry, folderId } = tasks[index];
        const url = entry.xmlUrl?.trim();
        if (!url) {
          failed += 1;
        } else {
          try {
            const key = normalizeFeedUrlForCompare(url);
            if (known.has(key)) {
              skipped += 1;
            } else {
              known.add(key);
              await feedFetcher.subscribe(url, folderId, {
                title: entry.title,
                customTitle:
                  entry.title && entry.title !== entry.xmlUrl ? entry.title : undefined,
                htmlUrl: entry.htmlUrl,
                sortOrder: importBaseOrder + index,
              });
              imported += 1;
            }
          } catch (error) {
            console.error('Failed to import feed from OPML entry:', error);
            failed += 1;
          }
        }
        completed += 1;
        setImportProgress({ completed, total: tasks.length });
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(IMPORT_CONCURRENCY, tasks.length) }, () => worker())
    );

    return { imported, skipped, failed };
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setImporting(true);
    setImportError(null);
    setImportStats(null);

    try {
      const text = await file.text();
      const stats = await runImport(text);
      setImportStats(stats);
      onCompleted?.();
      await updateUnreadBadge();
      showToast({
        title: t('importExport.importedCount', { count: stats.imported }),
        variant: 'success',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : t('importExport.importFailed');
      setImportError(message);
    } finally {
      setImporting(false);
      setImportProgress(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handlePresetImport = async (
    filename: 'default-subscriptions.opml' | 'author-subscriptions.opml'
  ) => {
    setImporting(true);
    setImportError(null);
    setImportStats(null);

    try {
      const url = chrome.runtime.getURL(filename);
      const res = await fetch(url);
      if (!res.ok) throw new Error(t('importExport.loadDefaultFailed'));
      const text = await res.text();
      const stats = await runImport(text);
      setImportStats(stats);
      onCompleted?.();
      await updateUnreadBadge();
      showToast({
        title: t('importExport.importedCount', { count: stats.imported }),
        variant: 'success',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : t('importExport.importFailed');
      setImportError(message);
    } finally {
      setImporting(false);
      setImportProgress(null);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    setExportError(null);

    try {
      const [feeds, folders] = await Promise.all([getAllFeeds(), getAllFolders()]);
      if (feeds.length === 0) {
        throw new Error(t('importExport.noFeedsToExport'));
      }

      const opml = generateOpml(feeds, folders);
      const blob = new Blob([opml], { type: 'text/xml' });
      const url = URL.createObjectURL(blob);

      const link = document.createElement('a');
      link.href = url;
      link.download = `rss-reader-subscriptions-${getLocalDateString()}.opml`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      const message = error instanceof Error ? error.message : t('importExport.exportFailed');
      setExportError(message);
    } finally {
      setExporting(false);
    }
  };

  const progressRatio =
    importProgress && importProgress.total > 0
      ? Math.round((importProgress.completed / importProgress.total) * 100)
      : 0;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/45 backdrop-blur-[2px] z-50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-full max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-hairline-strong bg-surface-elevated p-6 shadow-2xl focus:outline-none">
          <div className="mb-5 flex items-center justify-between border-b border-hairline pb-4">
            <Dialog.Title className="text-base font-semibold text-ink-primary">
              {t('importExport.title')}
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label={t('common.close')}
                className="rounded-lg p-1 text-ink-muted transition hover:bg-surface-hover hover:text-ink-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          <Dialog.Description className="sr-only">
            {t('importExport.description')}
          </Dialog.Description>

          <div className="space-y-4">
            <section className="rounded-xl border border-dashed border-hairline-strong bg-surface-rail/50 p-4">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-editorial-accent-soft text-editorial-accent">
                  <Upload className="h-4 w-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-sm font-semibold text-ink-primary">
                    {t('importExport.importTitle')}
                  </h3>
                  <p className="mt-1 text-xs text-ink-muted">
                    {t('importExport.importDesc')}
                  </p>
                  <div className="mt-3.5 flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleImportClick}
                      disabled={importing}
                    >
                      {importing ? t('importExport.importing') : t('importExport.selectFile')}
                    </Button>
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger asChild>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={importing}
                        >
                          <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                          {t('importExport.importPreset')}
                          <ChevronDown className="ml-1 h-3.5 w-3.5 opacity-70" />
                        </Button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content
                          align="start"
                          sideOffset={6}
                          className="z-[60] w-64 rounded-xl border border-hairline-strong bg-surface-elevated p-1.5 shadow-xl"
                        >
                          <DropdownMenu.Item
                            onSelect={() => void handlePresetImport('author-subscriptions.opml')}
                            className="flex cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 outline-none transition-colors hover:bg-surface-hover focus:bg-surface-hover"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex items-center gap-1.5 text-xs font-medium text-ink-primary">
                                <UserCheck className="h-3.5 w-3.5 text-editorial-accent flex-shrink-0" />
                                {t('importExport.authorPreset')}
                              </span>
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-editorial-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-editorial-accent">
                                🔥 {t('importExport.recommended')}
                              </span>
                            </div>
                            <span className="pl-5 text-[11px] text-ink-muted">
                              {t('importExport.authorPresetDesc')}
                            </span>
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            onSelect={() => void handlePresetImport('default-subscriptions.opml')}
                            className="mt-0.5 flex cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 outline-none transition-colors hover:bg-surface-hover focus:bg-surface-hover"
                          >
                            <span className="flex items-center gap-1.5 text-xs font-medium text-ink-primary">
                              <Sparkles className="h-3.5 w-3.5 text-ink-muted flex-shrink-0" />
                              {t('importExport.defaultPresetTitle')}
                            </span>
                            <span className="pl-5 text-[11px] text-ink-muted">
                              {t('importExport.defaultPresetDesc')}
                            </span>
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                    <Input
                      ref={fileInputRef}
                      type="file"
                      accept=".opml,.xml"
                      className="hidden"
                      onChange={handleFileChange}
                    />
                  </div>

                  {importProgress && (
                    <div className="mt-3 space-y-1.5">
                      <div className="flex items-center justify-between text-xs text-ink-secondary tabular-nums">
                        <span>
                          {t('importExport.importProgress', {
                            completed: importProgress.completed,
                            total: importProgress.total,
                          })}
                        </span>
                        <span>{progressRatio}%</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-hover">
                        <div
                          className="h-full bg-editorial-accent transition-all duration-150"
                          style={{ width: `${progressRatio}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {importStats && (
                    <div className="mt-3 rounded-lg border border-hairline bg-surface-elevated px-3 py-2 text-xs text-ink-secondary space-y-0.5 tabular-nums">
                      <p>{t('importExport.importedCount', { count: importStats.imported })}</p>
                      <p>{t('importExport.skippedCount', { count: importStats.skipped })}</p>
                      <p>{t('importExport.failedCount', { count: importStats.failed })}</p>
                    </div>
                  )}
                  {importError && (
                    <p className="mt-3 text-xs text-red-600 dark:text-red-400">{importError}</p>
                  )}
                </div>
              </div>
            </section>

            <section className="rounded-xl border border-hairline bg-surface-rail/40 p-4">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-editorial-accent-soft text-editorial-accent">
                  <Download className="h-4 w-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-sm font-semibold text-ink-primary">
                    {t('importExport.exportTitle')}
                  </h3>
                  <p className="mt-1 text-xs text-ink-muted">
                    {t('importExport.exportDesc')}
                  </p>
                  <div className="mt-3.5 flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleExport}
                      disabled={exporting}
                    >
                      <FileText className="mr-1.5 h-3.5 w-3.5" />
                      {exporting ? t('importExport.exporting') : t('importExport.exportOpml')}
                    </Button>
                  </div>
                  {exportError && (
                    <p className="mt-3 text-xs text-red-600 dark:text-red-400">{exportError}</p>
                  )}
                </div>
              </div>
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
