import React, { useState, useEffect } from 'react';
import { cn } from '@/lib/utils';

const MONOGRAM_TONES = [
  'bg-amber-800/15 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300',
  'bg-emerald-800/15 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-300',
  'bg-sky-800/15 text-sky-800 dark:bg-sky-400/15 dark:text-sky-300',
  'bg-rose-800/15 text-rose-800 dark:bg-rose-400/15 dark:text-rose-300',
  'bg-indigo-800/15 text-indigo-800 dark:bg-indigo-400/15 dark:text-indigo-300',
  'bg-stone-700/15 text-stone-700 dark:bg-stone-400/15 dark:text-stone-300',
];

function toneForTitle(title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i += 1) {
    hash = (hash * 31 + title.charCodeAt(i)) | 0;
  }
  return MONOGRAM_TONES[Math.abs(hash) % MONOGRAM_TONES.length];
}

interface FeedIconProps {
  favicon?: string;
  title: string;
  size?: 'xs' | 'sm' | 'md';
  showErrorDot?: boolean;
  errorTooltip?: string;
  className?: string;
}

export const FeedIcon: React.FC<FeedIconProps> = React.memo(
  ({ favicon, title, size = 'sm', showErrorDot = false, errorTooltip, className }) => {
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      setFailed(false);
    }, [favicon]);

    const sizeClass =
      size === 'xs'
        ? 'h-3.5 w-3.5 text-[9px]'
        : size === 'md'
          ? 'h-5 w-5 text-[11px]'
          : 'h-4 w-4 text-[10px]';

    const initial = (title.trim().charAt(0) || 'R').toUpperCase();

    return (
      <span
        className={cn('relative inline-flex flex-shrink-0 items-center justify-center', className)}
        title={showErrorDot && errorTooltip ? errorTooltip : undefined}
      >
        {favicon && !failed ? (
          <img
            src={favicon}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className={cn(sizeClass, 'rounded-[3px] object-contain')}
          />
        ) : (
          <span
            aria-hidden="true"
            className={cn(
              sizeClass,
              'inline-flex items-center justify-center rounded-[4px] font-semibold leading-none',
              toneForTitle(title)
            )}
          >
            {initial}
          </span>
        )}
        {showErrorDot && (
          <span
            aria-label={errorTooltip || 'Fetch error'}
            className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-red-500 ring-2 ring-surface-rail"
          />
        )}
      </span>
    );
  }
);

FeedIcon.displayName = 'FeedIcon';
