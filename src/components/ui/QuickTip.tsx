import type { ComponentProps, ReactElement, ReactNode } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { Button } from './Button';

export function QuickTipProvider({ children }: { children: ReactNode }) {
  return (
    <Tooltip.Provider delayDuration={120} skipDelayDuration={350} disableHoverableContent>
      {children}
    </Tooltip.Provider>
  );
}

interface QuickTipProps {
  label: string;
  children: ReactElement;
  describe?: boolean;
}

export function QuickTip({ label, children, describe = false }: QuickTipProps) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild aria-label={describe ? undefined : label}>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="bottom"
          sideOffset={6}
          collisionPadding={8}
          className="pointer-events-none z-[100] max-w-[min(20rem,90vw)] break-words rounded-md bg-ink-primary px-2.5 py-1.5 text-xs font-medium leading-4 text-surface-paper shadow-md"
        >
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function ToolButton({ label, ...props }: ComponentProps<typeof Button> & { label: string }) {
  return (
    <QuickTip label={label}>
      <Button type="button" variant="ghost" size="sm" {...props} />
    </QuickTip>
  );
}
