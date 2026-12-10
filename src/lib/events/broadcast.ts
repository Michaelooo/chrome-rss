const CHANNEL_NAME = 'chrome-rss-events';

export interface RefreshProgressEvent {
  type: 'FEED_REFRESH_PROGRESS';
  completed: number;
  total: number;
  failed: number;
  newArticles: number;
  currentFeedTitle?: string;
  done: boolean;
}

type BroadcastMessage = RefreshProgressEvent;

function createChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(CHANNEL_NAME);
  } catch {
    return null;
  }
}

let publisherChannel: BroadcastChannel | null | undefined;

export function broadcastRefreshProgress(
  payload: Omit<RefreshProgressEvent, 'type'>
): void {
  if (publisherChannel === undefined) {
    publisherChannel = createChannel();
  }
  if (!publisherChannel) return;
  try {
    const message: RefreshProgressEvent = {
      type: 'FEED_REFRESH_PROGRESS',
      ...payload,
    };
    publisherChannel.postMessage(message);
  } catch {
    // ignore closed/unavailable channel
  }
}

export function subscribeRefreshProgress(
  callback: (event: RefreshProgressEvent) => void
): () => void {
  const channel = createChannel();
  if (!channel) return () => {};

  const handler = (event: MessageEvent<BroadcastMessage>) => {
    if (event.data?.type === 'FEED_REFRESH_PROGRESS') {
      callback(event.data);
    }
  };
  channel.addEventListener('message', handler);
  return () => {
    channel.removeEventListener('message', handler);
    channel.close();
  };
}
