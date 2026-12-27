import React, { useEffect, useState } from 'react';
import * as ToastPrimitive from '@radix-ui/react-toast';
import { X, CheckCircle2, AlertCircle, Info } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface ToastPayload {
  id?: string;
  title: string;
  description?: string;
  variant?: 'default' | 'success' | 'error';
  duration?: number;
  action?: {
    label: string;
    icon?: React.ReactNode;
    onClick: () => void | Promise<void>;
  };
}

interface ToastRecord extends ToastPayload {
  id: string;
  open: boolean;
}

const TOAST_EVENT = 'chrome-rss-toast';

export function showToast(payload: ToastPayload): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ToastPayload>(TOAST_EVENT, { detail: payload }));
}

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<ToastPayload>).detail;
      if (!detail?.title) return;
      const id = detail.id || crypto.randomUUID();
      setToasts(prev => [...prev.slice(-3), { ...detail, id, open: true }]);
    };
    window.addEventListener(TOAST_EVENT, handler as EventListener);
    return () => window.removeEventListener(TOAST_EVENT, handler as EventListener);
  }, []);

  const dismiss = (id: string) => {
    setToasts(prev => prev.filter(item => item.id !== id));
  };

  return (
    <ToastPrimitive.Provider swipeDirection="right" duration={4500}>
      {children}
      {toasts.map(toast => (
        <ToastPrimitive.Root
          key={toast.id}
          open={toast.open}
          duration={toast.duration ?? (toast.action ? 6500 : 4000)}
          onOpenChange={open => {
            if (!open) dismiss(toast.id);
          }}
          className={cn(
            'group pointer-events-auto relative flex w-full items-center gap-3 overflow-hidden rounded-xl border p-3.5 shadow-xl transition-all',
            'bg-surface-elevated border-hairline-strong text-ink-primary'
          )}
        >
          {toast.variant === 'success' && (
            <CheckCircle2 className="h-4 w-4 flex-shrink-0 text-emerald-600 dark:text-emerald-400" />
          )}
          {toast.variant === 'error' && (
            <AlertCircle className="h-4 w-4 flex-shrink-0 text-red-600 dark:text-red-400" />
          )}
          {(!toast.variant || toast.variant === 'default') && (
            <Info className="h-4 w-4 flex-shrink-0 text-editorial-accent" />
          )}

          <div className="min-w-0 flex-1">
            <ToastPrimitive.Title className="text-[13px] font-medium leading-snug text-ink-primary">
              {toast.title}
            </ToastPrimitive.Title>
            {toast.description && (
              <ToastPrimitive.Description className="mt-0.5 text-xs text-ink-muted">
                {toast.description}
              </ToastPrimitive.Description>
            )}
          </div>

          {toast.action && (
            <ToastPrimitive.Action asChild altText={toast.action.label}>
              <button
                type="button"
                title={toast.action.label}
                aria-label={toast.action.label}
                onClick={() => {
                  void toast.action?.onClick();
                  dismiss(toast.id);
                }}
                className="flex-shrink-0 rounded-md bg-editorial-accent-soft px-2.5 py-1 text-xs font-semibold text-editorial-accent transition-colors hover:bg-editorial-accent hover:text-editorial-accent-ink"
              >
                {toast.action.icon ?? toast.action.label}
              </button>
            </ToastPrimitive.Action>
          )}

          <ToastPrimitive.Close
            aria-label="Close"
            className="flex-shrink-0 rounded p-1 text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink-primary"
          >
            <X className="h-3.5 w-3.5" />
          </ToastPrimitive.Close>
        </ToastPrimitive.Root>
      ))}
      <ToastPrimitive.Viewport className="fixed bottom-4 right-4 z-[100] flex max-h-screen w-full max-w-[360px] flex-col gap-2 outline-none" />
    </ToastPrimitive.Provider>
  );
};
