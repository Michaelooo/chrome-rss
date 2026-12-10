import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X, Keyboard } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface ShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const ShortcutsDialog: React.FC<ShortcutsDialogProps> = ({ open, onOpenChange }) => {
  const { t } = useTranslation();

  const sections = [
    {
      title: t('shortcuts.navigation'),
      items: [
        { keys: ['j', '↓'], label: t('shortcuts.nextArticle') },
        { keys: ['k', '↑'], label: t('shortcuts.prevArticle') },
        { keys: ['1 / 2 / 3'], label: t('shortcuts.filterSwitch') },
        { keys: ['/'], label: t('shortcuts.focusSearch') },
        { keys: ['⌘K'], label: t('shortcuts.commandPalette') },
      ],
    },
    {
      title: t('shortcuts.articleActions'),
      items: [
        { keys: ['m'], label: t('shortcuts.toggleRead') },
        { keys: ['s'], label: t('shortcuts.toggleStar') },
        { keys: ['v', 'o'], label: t('shortcuts.openOriginal') },
        { keys: ['f'], label: t('shortcuts.fetchFull') },
        { keys: ['t'], label: t('shortcuts.translate') },
        { keys: ['a'], label: t('shortcuts.summarize') },
      ],
    },
    {
      title: t('shortcuts.viewControl'),
      items: [
        { keys: ['r'], label: t('shortcuts.refresh') },
        { keys: ['z', '\\'], label: t('shortcuts.zenMode') },
        { keys: ['?'], label: t('shortcuts.showHelp') },
      ],
    },
  ];

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-hairline-strong bg-surface-elevated p-6 shadow-2xl focus:outline-none">
          <div className="mb-5 flex items-center justify-between border-b border-hairline pb-4">
            <div className="flex items-center gap-2.5">
              <Keyboard className="h-5 w-5 text-editorial-accent" />
              <Dialog.Title className="text-base font-semibold text-ink-primary">
                {t('shortcuts.title')}
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label={t('common.close')}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">{t('shortcuts.title')}</Dialog.Description>

          <div className="grid gap-6 sm:grid-cols-3">
            {sections.map(section => (
              <div key={section.title} className="space-y-2.5">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  {section.title}
                </h3>
                <div className="space-y-2">
                  {section.items.map(item => (
                    <div
                      key={item.label}
                      className="flex items-center justify-between gap-2 text-xs text-ink-secondary"
                    >
                      <span className="truncate">{item.label}</span>
                      <span className="flex flex-shrink-0 items-center gap-1">
                        {item.keys.map(k => (
                          <kbd
                            key={k}
                            className="rounded border border-hairline-strong bg-surface-rail px-1.5 py-0.5 font-mono text-[11px] text-ink-primary"
                          >
                            {k}
                          </kbd>
                        ))}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
