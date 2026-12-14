import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

export interface TocHeading {
  id: string;
  text: string;
  level: 1 | 2 | 3;
}

interface ArticleTocProps {
  headings: TocHeading[];
  activeId?: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}

export const ArticleToc: React.FC<ArticleTocProps> = ({
  headings,
  activeId,
  onSelect,
  onClose,
}) => {
  const { t } = useTranslation();
  const navRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!activeId || !navRef.current) return;
    const activeEl = navRef.current.querySelector<HTMLElement>('[data-toc-active="true"]');
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  if (headings.length < 3) return null;

  return (
    <aside
      aria-label={t('articleReader.outline')}
      className="w-60 flex-shrink-0 border-l border-hairline bg-surface-rail/70 flex flex-col min-h-0"
    >
      <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-hairline">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
          {t('articleReader.outline')}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close')}
          className="rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <nav ref={navRef} className="flex-1 overflow-y-auto p-2.5 space-y-0.5 editorial-scroll">
        {headings.map(heading => {
          const isActive = heading.id === activeId;
          return (
            <button
              key={heading.id}
              type="button"
              data-toc-active={isActive ? 'true' : undefined}
              onClick={() => onSelect(heading.id)}
              className={cn(
                'block w-full rounded-md px-2 py-1.5 text-left text-xs leading-snug transition-colors truncate',
                heading.level === 2 && 'pl-4',
                heading.level === 3 && 'pl-6 text-[11px]',
                isActive
                  ? 'bg-editorial-accent-soft text-editorial-accent font-medium'
                  : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
              )}
              title={heading.text}
            >
              {heading.text}
            </button>
          );
        })}
      </nav>
    </aside>
  );
};
