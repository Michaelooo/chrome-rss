import React, { useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Switch from '@radix-ui/react-switch';
import { AlertTriangle, Plus, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { FeedCheckButton, type FeedCheckState } from '@/components/feed/FeedCheckButton';
import { feedFetcher } from '@/lib/fetcher/feed-fetcher';
import { addFeedsInBatch, type BatchAddResult } from '@/lib/fetcher/batch-add-feeds';
import { updateUnreadBadge } from '@/lib/chrome/badge';
import { getFeedByUrl } from '@/lib/storage/db';
import { useAppStore } from '@/store';
import { buildFolderTree, folderPath } from '@/lib/utils/folder-tree';
import { cn } from '@/lib/utils';

interface AddFeedDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onFeedAdded: () => void;
}

/** 批量模式下的一行订阅源 */
interface BatchRow {
  key: string;
  name: string;
  url: string;
  checkState: FeedCheckState;
  checkText?: string;
}

let rowSeq = 0;
function createRow(): BatchRow {
  rowSeq += 1;
  return { key: `row-${rowSeq}`, name: '', url: '', checkState: 'idle' };
}

export const AddFeedDialog: React.FC<AddFeedDialogProps> = ({
  open,
  onOpenChange,
  onFeedAdded,
}) => {
  const { t } = useTranslation();
  const { folders, settings } = useAppStore();

  // 单条模式字段
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [checkMessage, setCheckMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const singleCheckState: FeedCheckState = checking
    ? 'checking'
    : checkMessage
      ? checkMessage.ok
        ? 'ok'
        : 'error'
      : 'idle';

  // 两种模式共享的设置
  const [folderId, setFolderId] = useState<string>('');
  const [fullContentFetch, setFullContentFetch] = useState(false);
  const [updateInterval, setUpdateInterval] = useState('');

  // 批量模式字段：切换模式时都保留，不做清空
  const [batchMode, setBatchMode] = useState(false);
  const [rows, setRows] = useState<BatchRow[]>(() => [createRow()]);
  const [batchResult, setBatchResult] = useState<BatchAddResult | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // 单条添加时检测到重复订阅源，先弹窗确认而不是直接拦掉
  const [duplicateFeed, setDuplicateFeed] = useState<{
    url: string;
    title?: string;
    existingTitle: string;
    existingFolder: string;
    targetFolder: string;
  } | null>(null);

  const globalInterval =
    typeof settings?.defaultUpdateInterval === 'number' &&
    Number.isFinite(settings.defaultUpdateInterval) &&
    settings.defaultUpdateInterval > 0
      ? settings.defaultUpdateInterval
      : 30;

  const folderOptions = useMemo(() => {
    const options: { id: string; label: string }[] = [];
    const walk = (nodes: ReturnType<typeof buildFolderTree>) => {
      for (const node of nodes) {
        options.push({ id: node.folder.id, label: folderPath(folders, node.folder.id) });
        walk(node.children);
      }
    };
    walk(buildFolderTree(folders));
    return options;
  }, [folders]);

  /** 校验单个 URL，返回规范化后的值，非法时抛出用户可读的错误 */
  const normalizeUrl = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) throw new Error(t('addFeed.urlRequired'));
    try {
      if (!['http:', 'https:'].includes(new URL(trimmed).protocol)) throw new Error();
    } catch {
      throw new Error(t('addFeed.urlInvalid'));
    }
    return trimmed;
  };

  /** 解析更新间隔；留空表示跟随全局默认 */
  const parseInterval = (raw: string): number => {
    const trimmed = raw.trim();
    if (trimmed === '') return 0;
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new Error(t('editFeed.updateIntervalInvalid'));
    }
    return parsed;
  };

  const checkUrl = async (rawUrl: string) => {
    const result = await feedFetcher.fetchFeed(normalizeUrl(rawUrl));
    if (result.notModified) {
      return { ok: false, text: t('addFeed.checkFailed') };
    }
    return { ok: true, text: t('addFeed.checkOk', { title: result.title || rawUrl }) };
  };

  // ---- 单条模式 ----

  const handleSingleCheck = async () => {
    setChecking(true);
    setCheckMessage(null);
    try {
      setCheckMessage(await checkUrl(url));
    } catch (err) {
      setCheckMessage({ ok: false, text: err instanceof Error ? err.message : t('addFeed.checkFailed') });
    } finally {
      setChecking(false);
    }
  };

  /** 真正执行添加；单条和「重复也照加」两条路径都走这里 */
  const submitSingle = async (trimmedUrl: string, nextUpdateInterval: number) => {
    setLoading(true);
    try {
      await feedFetcher.subscribe(trimmedUrl, folderId || undefined, {
        customTitle: name.trim() || undefined,
        fullContentFetch,
        updateInterval: nextUpdateInterval,
      });

      setName('');
      setUrl('');
      setCheckMessage(null);
      onOpenChange(false);
      onFeedAdded();
      await updateUnreadBadge();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add feed');
    } finally {
      setLoading(false);
    }
  };

  const handleSingleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    let trimmedUrl: string;
    let nextUpdateInterval: number;
    try {
      trimmedUrl = normalizeUrl(url);
      nextUpdateInterval = parseInterval(updateInterval);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }

    // 单条添加不静默跳过：地址已存在时先问用户要不要重复添加
    const existing = await getFeedByUrl(trimmedUrl);
    if (existing) {
      const existingFolder = existing.folderId
        ? folderOptions.find(option => option.id === existing.folderId)?.label ??
          t('addFeed.folderUnknown')
        : t('addFeed.folderNone');
      const targetFolder = folderId
        ? folderOptions.find(option => option.id === folderId)?.label ?? t('addFeed.folderUnknown')
        : t('addFeed.folderNone');

      setDuplicateFeed({
        url: trimmedUrl,
        title: name.trim() || undefined,
        existingTitle: existing.title,
        existingFolder,
        targetFolder,
      });
      return;
    }

    await submitSingle(trimmedUrl, nextUpdateInterval);
  };

  /** 用户确认「仍然添加」后继续提交 */
  const confirmDuplicateAdd = async () => {
    if (!duplicateFeed) return;
    const pending = duplicateFeed;
    setDuplicateFeed(null);
    let nextUpdateInterval: number;
    try {
      nextUpdateInterval = parseInterval(updateInterval);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    await submitSingle(pending.url, nextUpdateInterval);
  };

  // ---- 批量模式 ----

  const updateRow = (key: string, patch: Partial<BatchRow>) => {
    setRows(prev => prev.map(row => (row.key === key ? { ...row, ...patch } : row)));
  };

  const handleRowCheck = async (row: BatchRow) => {
    updateRow(row.key, { checkState: 'checking', checkText: undefined });
    try {
      const message = await checkUrl(row.url);
      updateRow(row.key, {
        checkState: message.ok ? 'ok' : 'error',
        checkText: message.text,
      });
    } catch (err) {
      updateRow(row.key, {
        checkState: 'error',
        checkText: err instanceof Error ? err.message : t('addFeed.checkFailed'),
      });
    }
  };

  const handleBatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBatchResult(null);

    const filled = rows.filter(row => row.url.trim() !== '');
    if (filled.length === 0) {
      setError(t('addFeed.batchNoUrl'));
      return;
    }

    let nextUpdateInterval: number;
    try {
      nextUpdateInterval = parseInterval(updateInterval);
      for (const row of filled) normalizeUrl(row.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }

    setLoading(true);
    try {
      const result = await addFeedsInBatch(
        filled.map(row => ({ name: row.name, url: row.url })),
        {
          folderId: folderId || undefined,
          fullContentFetch,
          updateInterval: nextUpdateInterval,
        }
      );
      setBatchResult(result);

      // 成功的行从列表里移除，失败和跳过的保留，方便用户改完再提交
      if (result.added.length > 0) {
        const addedUrls = new Set(result.added.map(item => item.url));
        const rest = rows.filter(row => !addedUrls.has(row.url.trim()));
        setRows(rest.length > 0 ? rest : [createRow()]);
      }

      onFeedAdded();
      await updateUnreadBadge();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add feeds');
    } finally {
      setLoading(false);
    }
  };

  const handleClose = (next: boolean) => {
    if (!next) {
      // 关闭时只清结果提示，两个模式各自的输入都保留
      setBatchResult(null);
      setError('');
      setCheckMessage(null);
    }
    onOpenChange(next);
  };

  const settingFields = (
    <>
      <div className="flex items-start gap-3 rounded-lg border border-gray-200 dark:border-gray-700 p-3">
        <Switch.Root
          id="new-feed-full-content"
          checked={fullContentFetch}
          onCheckedChange={setFullContentFetch}
          className="relative mt-0.5 inline-flex h-5 w-9 flex-shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2 data-[state=checked]:bg-primary-600 data-[state=unchecked]:bg-gray-200 dark:data-[state=unchecked]:bg-gray-600"
        >
          <Switch.Thumb className="pointer-events-none block h-4 w-4 rounded-full bg-white shadow-lg ring-0 transition-transform data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0" />
        </Switch.Root>
        <div className="flex-1">
          <label
            htmlFor="new-feed-full-content"
            className="block cursor-pointer text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            {t('addFeed.fullContentFetchLabel')}
          </label>
          <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            {t('addFeed.fullContentFetchDesc')}
          </p>
        </div>
      </div>

      <div>
        <label
          htmlFor="new-feed-update-interval"
          className="mb-2 block text-sm font-medium text-gray-700 dark:text-gray-300"
        >
          {t('addFeed.updateIntervalLabel')}
        </label>
        <Input
          id="new-feed-update-interval"
          type="number"
          min="1"
          placeholder={t('addFeed.updateIntervalPlaceholder', { minutes: globalInterval })}
          value={updateInterval}
          onChange={e => setUpdateInterval(e.target.value)}
        />
        <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
          {t('addFeed.updateIntervalDesc', { minutes: globalInterval })}
        </p>
      </div>

      <div>
        <label
          htmlFor="new-feed-folder"
          className="mb-2 block text-sm font-medium text-gray-700 dark:text-gray-300"
        >
          {t('addFeed.folderLabel')}
        </label>
        <select
          id="new-feed-folder"
          value={folderId}
          onChange={e => setFolderId(e.target.value)}
          className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
        >
          <option value="">{t('addFeed.folderNone')}</option>
          {folderOptions.map(option => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
    </>
  );

  return (
    <Dialog.Root open={open} onOpenChange={handleClose}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content
          className={cn(
            'fixed left-1/2 top-1/2 z-50 max-h-[90vh] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg bg-white p-6 shadow-xl dark:bg-gray-900',
            batchMode ? 'w-full max-w-3xl' : 'w-full max-w-md'
          )}
        >
          <div className="mb-4 flex items-center justify-between gap-3">
            <Dialog.Title className="text-lg font-semibold text-gray-900 dark:text-gray-100">
              {batchMode ? t('addFeed.batchTitle') : t('addFeed.title')}
            </Dialog.Title>
            <div className="flex items-center gap-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
                <Switch.Root
                  checked={batchMode}
                  onCheckedChange={setBatchMode}
                  aria-label={t('addFeed.batchToggle')}
                  className="relative inline-flex h-5 w-9 flex-shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-primary-500 data-[state=checked]:bg-primary-600 data-[state=unchecked]:bg-gray-200 dark:data-[state=unchecked]:bg-gray-600"
                >
                  <Switch.Thumb className="pointer-events-none block h-4 w-4 rounded-full bg-white shadow-lg ring-0 transition-transform data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0" />
                </Switch.Root>
                {t('addFeed.batchToggle')}
              </label>
              <Dialog.Close asChild>
                <button className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
                  <X className="h-5 w-5" />
                </button>
              </Dialog.Close>
            </div>
          </div>

          <Dialog.Description className="sr-only">
            {t('addFeed.description')}
          </Dialog.Description>

          {batchMode ? (
            <form onSubmit={handleBatchSubmit} className="space-y-4">
              <div className="space-y-3">
                {rows.map((row, index) => (
                  <div
                    key={row.key}
                    className="rounded-lg border border-gray-200 p-3 dark:border-gray-700"
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                        {t('addFeed.batchRowLabel', { index: index + 1 })}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setRows(prev =>
                            prev.length > 1 ? prev.filter(item => item.key !== row.key) : prev
                          )
                        }
                        disabled={rows.length === 1}
                        className="p-1 text-gray-400 hover:text-red-500 disabled:opacity-30 dark:hover:text-red-400"
                        aria-label={t('addFeed.batchRemoveRow')}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="space-y-2">
                      <Input
                        type="text"
                        placeholder={t('addFeed.namePlaceholder')}
                        value={row.name}
                        onChange={e => updateRow(row.key, { name: e.target.value })}
                      />
                      <div className="flex gap-2">
                        <Input
                          type="url"
                          placeholder="https://example.com/feed.xml"
                          value={row.url}
                          onChange={e =>
                            updateRow(row.key, {
                              url: e.target.value,
                              checkState: 'idle',
                              checkText: undefined,
                            })
                          }
                          className="flex-1"
                        />
                        <FeedCheckButton
                          state={row.checkState}
                          onClick={() => void handleRowCheck(row)}
                          disabled={!row.url.trim()}
                        />
                      </div>
                      {row.checkText && (
                        <p
                          className={cn(
                            'text-xs',
                            row.checkState === 'ok'
                              ? 'text-green-600 dark:text-green-400'
                              : 'text-red-600 dark:text-red-400'
                          )}
                        >
                          {row.checkText}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setRows(prev => [...prev, createRow()])}
                  className="flex-1"
                >
                  <Plus className="mr-1 h-4 w-4" />
                  {t('addFeed.batchAddRow')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setRows([createRow()]);
                    setBatchResult(null);
                    setError('');
                  }}
                  disabled={loading}
                  className="shrink-0 border-red-300 text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-900/20"
                >
                  <Trash2 className="mr-1 h-4 w-4" />
                  {t('addFeed.batchClearAll')}
                </Button>
              </div>

              <div className="border-t border-gray-200 pt-4 dark:border-gray-800">
                <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
                  {t('addFeed.batchSharedHint')}
                </p>
                <div className="space-y-4">{settingFields}</div>
              </div>

              {batchResult && (
                <div className="space-y-2 rounded-lg border border-gray-200 p-3 text-xs dark:border-gray-700">
                  <p className="text-green-600 dark:text-green-400">
                    {t('addFeed.batchAdded', { count: batchResult.added.length })}
                  </p>
                  {batchResult.skipped.length > 0 && (
                    <div className="text-amber-600 dark:text-amber-400">
                      <p>{t('addFeed.batchSkipped', { count: batchResult.skipped.length })}</p>
                      <ul className="mt-1 space-y-0.5">
                        {batchResult.skipped.map(item => (
                          <li key={item.url} className="truncate">
                            · {item.title || item.url}
                          </li>
                        ))}
                      </ul>
                      <p className="mt-1">{t('addFeed.batchSkippedHint')}</p>
                    </div>
                  )}
                  {batchResult.failed.length > 0 && (
                    <div className="text-red-600 dark:text-red-400">
                      <p>{t('addFeed.batchFailed', { count: batchResult.failed.length })}</p>
                      <ul className="mt-1 space-y-0.5">
                        {batchResult.failed.map(item => (
                          <li key={item.url} className="truncate" title={item.error}>
                            · {item.title || item.url}（{item.error}）
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {error && <div className="text-sm text-red-600 dark:text-red-400">{error}</div>}

              <div className="flex justify-end gap-3">
                <Button type="button" variant="ghost" onClick={() => handleClose(false)} disabled={loading}>
                  {t('common.close')}
                </Button>
                <Button type="submit" disabled={loading}>
                  {loading ? t('addFeed.adding') : t('addFeed.batchSubmit')}
                </Button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleSingleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="new-feed-name"
                  className="mb-2 block text-sm font-medium text-gray-700 dark:text-gray-300"
                >
                  {t('addFeed.nameLabel')}
                </label>
                <Input
                  id="new-feed-name"
                  type="text"
                  placeholder={t('addFeed.namePlaceholder')}
                  value={name}
                  onChange={e => setName(e.target.value)}
                  autoFocus
                />
              </div>

              <div>
                <label
                  htmlFor="new-feed-url"
                  className="mb-2 block text-sm font-medium text-gray-700 dark:text-gray-300"
                >
                  {t('addFeed.urlLabel')}
                </label>
                <div className="flex gap-2">
                  <Input
                    id="new-feed-url"
                    type="url"
                    placeholder="https://example.com/feed.xml"
                    value={url}
                    onChange={e => {
                      setUrl(e.target.value);
                      setCheckMessage(null);
                    }}
                    required
                    className="flex-1"
                  />
                  <FeedCheckButton
                    state={singleCheckState}
                    onClick={() => void handleSingleCheck()}
                    disabled={!url.trim()}
                  />
                </div>
                {checkMessage && (
                  <p
                    className={cn(
                      'mt-1 text-xs',
                      checkMessage.ok
                        ? 'text-green-600 dark:text-green-400'
                        : 'text-red-600 dark:text-red-400'
                    )}
                  >
                    {checkMessage.text}
                  </p>
                )}
              </div>

              {settingFields}

              {error && <div className="text-sm text-red-600 dark:text-red-400">{error}</div>}

              <div className="flex justify-end gap-3">
                <Button type="button" variant="ghost" onClick={() => handleClose(false)} disabled={loading}>
                  {t('common.cancel')}
                </Button>
                <Button type="submit" disabled={loading}>
                  {loading ? t('addFeed.adding') : t('addFeed.submit')}
                </Button>
              </div>
            </form>
          )}
        </Dialog.Content>
      </Dialog.Portal>

      {/* 重复订阅源确认：单条添加时不静默跳过，交给用户决定 */}
      <Dialog.Root open={!!duplicateFeed} onOpenChange={open => !open && setDuplicateFeed(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/50" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[60] w-full max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-lg bg-white p-5 shadow-xl dark:bg-gray-900">
            <div className="mb-3 flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 flex-shrink-0 text-amber-500" />
              <div>
                <Dialog.Title className="text-base font-semibold text-gray-900 dark:text-gray-100">
                  {t('addFeed.duplicateTitle')}
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                  {t('addFeed.duplicateDesc')}
                </Dialog.Description>
              </div>
            </div>

            {duplicateFeed && (
              <dl className="mb-4 space-y-1.5 rounded-lg bg-gray-50 p-3 text-xs dark:bg-gray-800/60">
                <div className="flex gap-2">
                  <dt className="w-20 flex-shrink-0 text-gray-500 dark:text-gray-400">
                    {t('addFeed.duplicateExisting')}
                  </dt>
                  <dd className="min-w-0 flex-1 truncate text-gray-800 dark:text-gray-200">
                    {duplicateFeed.existingTitle}（{duplicateFeed.existingFolder}）
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="w-20 flex-shrink-0 text-gray-500 dark:text-gray-400">
                    {t('addFeed.duplicateTarget')}
                  </dt>
                  <dd className="min-w-0 flex-1 truncate text-gray-800 dark:text-gray-200">
                    {duplicateFeed.title ?? t('addFeed.duplicateKeepTitle')}（
                    {duplicateFeed.targetFolder}）
                  </dd>
                </div>
              </dl>
            )}

            <p className="mb-4 text-xs text-gray-500 dark:text-gray-400">
              {t('addFeed.duplicateHint')}
            </p>

            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setDuplicateFeed(null)}>
                {t('common.cancel')}
              </Button>
              <Button type="button" onClick={() => void confirmDuplicateAdd()} disabled={loading}>
                {t('addFeed.duplicateConfirm')}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </Dialog.Root>
  );
};
