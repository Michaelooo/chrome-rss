import React from 'react';
import { cn } from '@/lib/utils';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'ghost' | 'outline' | 'destructive';
  size?: 'sm' | 'md' | 'lg';
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size = 'md', ...props }, ref) => {
    return (
      <button
        ref={ref}
        className={cn(
          'inline-flex items-center justify-center rounded-lg font-medium transition-colors select-none',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-editorial-accent/60 focus-visible:ring-offset-1 focus-visible:ring-offset-surface-paper',
          'disabled:pointer-events-none disabled:opacity-45',
          {
            'bg-editorial-accent text-editorial-accent-ink hover:bg-editorial-accent-hover shadow-xs':
              variant === 'default',
            'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary':
              variant === 'ghost',
            'border border-hairline-strong bg-surface-elevated text-ink-primary hover:bg-surface-hover':
              variant === 'outline',
            'bg-red-600 text-white hover:bg-red-700 dark:bg-red-700 dark:hover:bg-red-600':
              variant === 'destructive',
          },
          {
            'h-8 px-2.5 text-xs': size === 'sm',
            'h-9 px-3.5 text-sm': size === 'md',
            'h-11 px-5 text-base': size === 'lg',
          },
          className
        )}
        {...props}
      />
    );
  }
);

Button.displayName = 'Button';
