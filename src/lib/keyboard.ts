export type AppCommand =
  | 'next-article'
  | 'prev-article'
  | 'toggle-read'
  | 'toggle-star'
  | 'open-original'
  | 'fetch-full'
  | 'toggle-translate'
  | 'summarize'
  | 'refresh-all'
  | 'focus-search'
  | 'open-command-palette'
  | 'open-shortcuts'
  | 'toggle-zen'
  | 'mark-all-read';

const COMMAND_EVENT = 'chrome-rss-command';

export function dispatchAppCommand(command: AppCommand): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<AppCommand>(COMMAND_EVENT, { detail: command }));
}

export function subscribeAppCommand(callback: (command: AppCommand) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const command = (event as CustomEvent<AppCommand>).detail;
    if (command) callback(command);
  };
  window.addEventListener(COMMAND_EVENT, handler as EventListener);
  return () => window.removeEventListener(COMMAND_EVENT, handler as EventListener);
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export function hasOpenDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector('[role="dialog"][data-state="open"], [role="dialog"][aria-modal="true"]'));
}
