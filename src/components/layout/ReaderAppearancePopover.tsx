import React from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Type, Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Settings } from '@/types';
import { cn } from '@/lib/utils';

interface ReaderAppearancePopoverProps {
  settings: Settings | null;
  onUpdateSettings: (updates: Partial<Settings>) => Promise<void>;
}

const THEME_OPTIONS: {
  value: Settings['theme'];
  tKey: string;
  swatchClass: string;
}[] = [
  { value: 'light', tKey: 'settings.themeLight', swatchClass: 'bg-[#fdfcfa] border-[#d5cdc0]' },
  { value: 'sepia', tKey: 'settings.themeSepia', swatchClass: 'bg-[#f6efe0] border-[#c8b896]' },
  { value: 'dark', tKey: 'settings.themeDark', swatchClass: 'bg-[#1e1d1a] border-[#3f3c36]' },
  {
    value: 'auto',
    tKey: 'settings.themeAuto',
    swatchClass: 'bg-gradient-to-br from-[#fdfcfa] 50% to-[#1e1d1a] 50% border-[#9e9588]',
  },
];

const FONT_FAMILY_OPTIONS: { value: string; tKey: string; previewClass: string }[] = [
  { value: 'editorial-serif', tKey: 'settings.fontSerif', previewClass: 'font-editorial-serif' },
  { value: 'clean-sans', tKey: 'settings.fontSans', previewClass: 'font-clean-sans' },
  { value: 'literary-mono', tKey: 'settings.fontMono', previewClass: 'font-literary-mono' },
];

const FONT_SIZE_OPTIONS: { value: Settings['fontSize']; label: string }[] = [
  { value: 'small', label: 'S' },
  { value: 'medium', label: 'M' },
  { value: 'large', label: 'L' },
  { value: 'xlarge', label: 'XL' },
];

const CONTENT_WIDTH_OPTIONS: { value: Settings['contentWidth']; tKey: string }[] = [
  { value: 'narrow', tKey: 'settings.contentWidthNarrow' },
  { value: 'standard', tKey: 'settings.contentWidthStandard' },
  { value: 'wide', tKey: 'settings.contentWidthWide' },
  { value: 'xwide', tKey: 'settings.contentWidthXWide' },
];

export function resolveFontFamilyClass(fontFamily?: string): string {
  if (fontFamily === 'literary-mono') return 'font-literary-mono';
  if (fontFamily === 'clean-sans' || fontFamily === 'system-ui') return 'font-clean-sans';
  return 'font-editorial-serif';
}

export const ReaderAppearancePopover: React.FC<ReaderAppearancePopoverProps> = ({
  settings,
  onUpdateSettings,
}) => {
  const { t } = useTranslation();
  const currentTheme = settings?.theme ?? 'auto';
  const currentFont =
    settings?.fontFamily === 'system-ui'
      ? 'clean-sans'
      : settings?.fontFamily || 'editorial-serif';
  const currentSize = settings?.fontSize ?? 'medium';
  const currentWidth = settings?.contentWidth ?? 'standard';

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          title={t('articleReader.appearance')}
          aria-label={t('articleReader.appearance')}
          className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary"
        >
          <Type className="h-3.5 w-3.5" />
          <span className="font-editorial-serif text-[13px]">Aa</span>
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          onCloseAutoFocus={e => e.preventDefault()}
          className="z-50 w-72 rounded-2xl border border-hairline-strong bg-surface-elevated p-4 shadow-2xl space-y-4"
        >
          {/* Theme Swatches */}
          <div>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
              {t('settings.theme')}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {THEME_OPTIONS.map(opt => {
                const active = currentTheme === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => void onUpdateSettings({ theme: opt.value })}
                    className={cn(
                      'flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors',
                      active
                        ? 'border-editorial-accent bg-editorial-accent-soft text-editorial-accent font-medium'
                        : 'border-hairline text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
                    )}
                  >
                    <span className={cn('h-3.5 w-3.5 rounded-full border flex-shrink-0', opt.swatchClass)} />
                    <span className="truncate">{t(opt.tKey)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Font Family */}
          <div>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
              {t('settings.fontFamily')}
            </div>
            <div className="space-y-1">
              {FONT_FAMILY_OPTIONS.map(opt => {
                const active = currentFont === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => void onUpdateSettings({ fontFamily: opt.value })}
                    className={cn(
                      'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors',
                      active
                        ? 'bg-editorial-accent-soft text-editorial-accent font-medium'
                        : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
                    )}
                  >
                    <span className={opt.previewClass}>{t(opt.tKey)}</span>
                    {active && <Check className="h-3.5 w-3.5" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Font Size */}
          <div>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
              {t('articleReader.fontSize')}
            </div>
            <div className="grid grid-cols-4 gap-1 rounded-lg bg-surface-rail p-1 border border-hairline">
              {FONT_SIZE_OPTIONS.map(opt => {
                const active = currentSize === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => void onUpdateSettings({ fontSize: opt.value })}
                    className={cn(
                      'rounded-md py-1 text-xs font-medium transition-colors',
                      active
                        ? 'bg-surface-elevated text-editorial-accent shadow-xs'
                        : 'text-ink-muted hover:text-ink-primary'
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Content Width */}
          <div>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
              {t('articleReader.width')}
            </div>
            <div className="grid grid-cols-4 gap-1 rounded-lg bg-surface-rail p-1 border border-hairline">
              {CONTENT_WIDTH_OPTIONS.map(opt => {
                const active = currentWidth === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => void onUpdateSettings({ contentWidth: opt.value })}
                    className={cn(
                      'rounded-md py-1 text-[11px] font-medium transition-colors',
                      active
                        ? 'bg-surface-elevated text-editorial-accent shadow-xs'
                        : 'text-ink-muted hover:text-ink-primary'
                    )}
                  >
                    {t(opt.tKey)}
                  </button>
                );
              })}
            </div>
          </div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
};
