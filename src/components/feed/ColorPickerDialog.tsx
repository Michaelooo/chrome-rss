import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { ITEM_BACKGROUND_COLORS, ITEM_TEXT_COLORS } from '@/lib/utils/color';

interface ColorPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  value?: string;
  textValue?: string;
  onSelect: (backgroundColor?: string, textColor?: string) => void;
}

export const ColorPickerDialog: React.FC<ColorPickerDialogProps> = ({
  open,
  onOpenChange,
  title,
  value,
  textValue,
  onSelect,
}) => {
  const { t } = useTranslation();
  const [background, setBackground] = useState<string | undefined>(value);
  const [text, setText] = useState<string | undefined>(textValue);

  useEffect(() => {
    if (open) {
      setBackground(value);
      setText(textValue);
    }
  }, [open, value, textValue]);

  const apply = () => {
    onSelect(background, text);
    onOpenChange(false);
  };

  const reset = () => {
    setBackground(undefined);
    setText(undefined);
    onSelect(undefined, undefined);
    onOpenChange(false);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg bg-white p-6 shadow-xl dark:bg-gray-900">
          <div className="mb-4 flex items-center justify-between">
            <Dialog.Title className="text-lg font-semibold text-gray-900 dark:text-gray-100">
              {title}
            </Dialog.Title>
            <Dialog.Close asChild>
              <button className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
                <X className="h-5 w-5" />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="mb-4 text-sm text-gray-500 dark:text-gray-400">
            {t('sidebar.colorHint')}
          </Dialog.Description>

          <div className="space-y-5">
            <section>
              <h3 className="mb-2 text-sm font-medium text-gray-700 dark:text-gray-300">
                {t('sidebar.backgroundColor')}
              </h3>
              <div className="grid grid-cols-6 gap-2">
                {ITEM_BACKGROUND_COLORS.map(color => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => setBackground(color)}
                    className="flex h-9 items-center justify-center rounded-md border border-gray-300 dark:border-gray-600"
                    style={{ backgroundColor: color }}
                    aria-label={color}
                  >
                    {background?.toLowerCase() === color.toLowerCase() && (
                      <Check className="h-4 w-4 text-gray-700" />
                    )}
                  </button>
                ))}
              </div>
              <label className="mt-2 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                {t('sidebar.customColor')}
                <input
                  type="color"
                  value={background || '#ffffff'}
                  onChange={event => setBackground(event.target.value)}
                  className="h-7 w-10 cursor-pointer rounded border border-gray-300 bg-transparent p-0 dark:border-gray-600"
                />
              </label>
            </section>

            <section>
              <h3 className="mb-2 text-sm font-medium text-gray-700 dark:text-gray-300">
                {t('sidebar.textColor')}
              </h3>
              <div className="grid grid-cols-6 gap-2">
                {ITEM_TEXT_COLORS.map(color => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => setText(color)}
                    className="flex h-9 items-center justify-center rounded-md border border-gray-300 text-xs font-semibold dark:border-gray-600"
                    style={{ backgroundColor: color, color: color === '#ffffff' ? '#111827' : '#ffffff' }}
                    aria-label={color}
                  >
                    {text?.toLowerCase() === color.toLowerCase() && <Check className="h-4 w-4" />}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                <button
                  type="button"
                  onClick={() => setText(undefined)}
                  className="rounded border border-gray-300 px-2 py-1 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-800"
                >
                  {t('sidebar.autoTextColor')}
                </button>
                <label className="flex items-center gap-2">
                  {t('sidebar.customColor')}
                  <input
                    type="color"
                    value={text || '#111827'}
                    onChange={event => setText(event.target.value)}
                    className="h-7 w-10 cursor-pointer rounded border border-gray-300 bg-transparent p-0 dark:border-gray-600"
                  />
                </label>
              </div>
            </section>
          </div>

          <div className="mt-5 flex items-center justify-between">
            <Button variant="outline" onClick={reset}>
              {t('sidebar.colorReset')}
            </Button>
            <div className="flex items-center gap-2">
              <Button variant="ghost" onClick={() => onOpenChange(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={apply}>{t('sidebar.colorApply')}</Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
