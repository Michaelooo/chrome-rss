import React, { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { useAppStore } from '@/store';
import { buildFolderTree, folderPath } from '@/lib/utils/folder-tree';

interface MoveFeedsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  feedIds: string[];
  onMoved: () => void;
}

/** 多选订阅源的批量移动对话框 */
export const MoveFeedsDialog: React.FC<MoveFeedsDialogProps> = ({
  open,
  onOpenChange,
  feedIds,
  onMoved,
}) => {
  const { t } = useTranslation();
  const { folders, moveFeedToFolder } = useAppStore();
  const [parentId, setParentId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setParentId('');
      setError('');
    }
  }, [open]);

  const parentOptions = useMemo(() => {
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

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (feedIds.length === 0) return;

    setLoading(true);
    setError('');
    try {
      for (const feedId of feedIds) {
        await moveFeedToFolder(feedId, parentId || undefined);
      }
      onOpenChange(false);
      onMoved();
    } catch (err) {
      console.error('Failed to move feeds:', err);
      setError(t('moveFeeds.failed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-white dark:bg-gray-900 rounded-lg shadow-xl p-6 w-full max-w-md z-50">
          <div className="flex items-center justify-between mb-4">
            <Dialog.Title className="text-lg font-semibold text-gray-900 dark:text-gray-100">
              {t('moveFeeds.title')}
            </Dialog.Title>
            <Dialog.Close asChild>
              <button className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
                <X className="w-5 h-5" />
              </button>
            </Dialog.Close>
          </div>

          <Dialog.Description className="sr-only">
            {t('moveFeeds.description', { count: feedIds.length })}
          </Dialog.Description>

          <form onSubmit={handleSubmit} className="space-y-4">
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {t('moveFeeds.description', { count: feedIds.length })}
            </p>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                {t('moveFeeds.destination')}
              </label>
              <select
                value={parentId}
                onChange={event => setParentId(event.target.value)}
                className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
              >
                <option value="">{t('moveFeeds.root')}</option>
                {parentOptions.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

            <div className="flex justify-end gap-3">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={loading}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={loading}>
                {loading ? t('moveFeeds.moving') : t('moveFeeds.move')}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
