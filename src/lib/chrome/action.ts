import type { Settings } from '@/types';

const POPUP_PATH = 'popup.html';

export async function applyActionClickBehavior(behavior: Settings['actionClickBehavior']): Promise<void> {
  if (!chrome.action?.setPopup) return;
  await chrome.action.setPopup({ popup: behavior === 'reader' ? '' : POPUP_PATH });
}
