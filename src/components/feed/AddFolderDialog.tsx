import React, { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useAppStore } from '@/store';
import { buildFolderTree, folderPath } from '@/lib/utils/folder-tree';

interface AddFolderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onFolderAdded: () => void;
  /** 打开时预选的父级（右键「新建子文件夹」会传） */
  defaultParentId?: string;
}

export const AddFolderDialog: React.FC<AddFolderDialogProps> = ({
  open,
  onOpenChange,
  onFolderAdded,
  defaultParentId,
}) => {
  const { t } = useTranslation();
  const { addFolder, folders } = useAppStore();
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // 空串表示放在最外层
  const [parentId, setParentId] = useState('');

  // 每次打开时按传入的预选值重置
  useEffect(() => {
    if (open) {
      setParentId(defaultParentId ?? '');
      setName('');
      setError('');
    }
  }, [open, defaultParentId]);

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t('addFolder.nameRequired'));
      return;
    }

    setLoading(true);
    try {
      const siblingCount = folders.filter(f => (f.parentId ?? '') === parentId).length;
      await addFolder({
        name: trimmed,
        parentId: parentId || undefined,
        order: siblingCount,
        isExpanded: true,
      });
      setName('');
      setParentId('');
      onOpenChange(false);
      onFolderAdded();
    } catch (err) {
      console.error('Failed to add folder:', err);
      setError(t('addFolder.createFailed'));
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
              {t('addFolder.title')}
            </Dialog.Title>
            <Dialog.Close asChild>
              <button className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
                <X className="w-5 h-5" />
              </button>
            </Dialog.Close>
          </div>

          <Dialog.Description className="sr-only">
            {t('addFolder.description')}
          </Dialog.Description>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="folder-name"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2"
              >
                {t('addFolder.nameLabel')}
              </label>
              <Input
                id="folder-name"
                type="text"
                placeholder={t('addFolder.namePlaceholder')}
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            </div>

            <div>
              <label
                htmlFor="folder-parent"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2"
              >
                {t('addFolder.parentLabel')}
              </label>
              <select
                id="folder-parent"
                value={parentId}
                onChange={e => setParentId(e.target.value)}
                className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
              >
                <option value="">{t('addFolder.parentNone')}</option>
                {parentOptions.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {t('addFolder.parentHint')}
              </p>
            </div>

            {error && (
              <div className="text-sm text-red-600 dark:text-red-400">{error}</div>
            )}

            <div className="flex justify-end gap-3">
              <Button
                type="button"
                variant="ghost"
                onClick={() => onOpenChange(false)}
                disabled={loading}
              >
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={loading}>
                {loading ? t('addFolder.creating') : t('addFolder.create')}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
