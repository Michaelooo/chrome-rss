import React from 'react';
import { Check, Loader2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';

export type FeedCheckState = 'idle' | 'checking' | 'ok' | 'error';

interface FeedCheckButtonProps {
  state: FeedCheckState;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}

/**
 * 订阅源「检查」按钮：检查时转圈，成功后图标转一圈定格为绿色。
 */
export const FeedCheckButton: React.FC<FeedCheckButtonProps> = ({
  state,
  onClick,
  disabled,
  className,
}) => {
  const { t } = useTranslation();
  const checking = state === 'checking';

  return (
    <Button
      type="button"
      variant="outline"
      onClick={onClick}
      disabled={disabled || checking}
      className={cn(
        'min-w-[76px] gap-1.5 transition-colors duration-300',
        checking && 'disabled:opacity-100',
        state === 'ok' &&
          'border-green-500 bg-green-50 text-green-700 hover:bg-green-50 dark:border-green-500 dark:bg-green-900/20 dark:text-green-400 dark:hover:bg-green-900/20',
        state === 'error' &&
          'border-red-400 bg-red-50 text-red-600 hover:bg-red-50 dark:border-red-500 dark:bg-red-900/20 dark:text-red-400 dark:hover:bg-red-900/20',
        className
      )}
    >
      {checking ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : state === 'ok' ? (
        <Check className="feed-check-success h-4 w-4" />
      ) : state === 'error' ? (
        <X className="h-4 w-4" />
      ) : null}
      <span>
        {checking
          ? t('addFeed.checking')
          : state === 'ok'
            ? t('addFeed.checkPassed')
            : state === 'error'
              ? t('addFeed.checkFailedShort')
              : t('addFeed.check')}
      </span>
    </Button>
  );
};
