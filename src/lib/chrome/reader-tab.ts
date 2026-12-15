export async function openReaderPage(hash?: string): Promise<void> {
  const relativeUrl = hash ? `index.html#${hash}` : 'index.html';
  const baseUrl = chrome.runtime?.getURL?.('index.html');
  const fullUrl = chrome.runtime?.getURL?.(relativeUrl) || relativeUrl;

  if (baseUrl && chrome.tabs?.query && chrome.tabs?.update) {
    try {
      const existingTabs = await chrome.tabs.query({ url: `${baseUrl}*` });
      const targetTab = existingTabs.find(tab => typeof tab.id === 'number');
      if (targetTab?.id !== undefined) {
        await chrome.tabs.update(targetTab.id, { url: fullUrl, active: true });
        if (typeof targetTab.windowId === 'number') {
          await chrome.windows?.update?.(targetTab.windowId, { focused: true }).catch(() => {});
        }
        return;
      }
    } catch {
      // Fall back to creating a new tab
    }
  }

  await chrome.tabs.create({ url: fullUrl });
}
