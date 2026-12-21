// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import fc from 'fast-check';
import { beforeAll, afterEach, afterAll, expect, it, vi } from 'vitest';
import { db, addFeed, updateSettings, getSettings } from '../src/lib/storage/db';

const event = () => ({ addListener: vi.fn() });
const runtime = { onStartup: event(), onInstalled: event(), onMessage: event(), sendMessage: vi.fn(async () => {}) };
const alarms = new Map();
const badge = vi.fn();
const chromeFixture = {
  runtime,
  alarms: {
    onAlarm: event(),
    clear: async name => alarms.delete(name),
    create: async (name, options) => alarms.set(name, options.periodInMinutes),
  },
  action: { setBadgeText: badge, setBadgeBackgroundColor: vi.fn() },
  notifications: { create: vi.fn() },
  tabs: { query: async () => [] },
};

beforeAll(async () => {
  vi.stubGlobal('chrome', chromeFixture);
  await getSettings();
  await updateSettings({ enableNotifications: false });
  await import('../src/background/index');
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => { await db.delete(); vi.unstubAllGlobals(); });

async function resetFeeds(origins) {
  await db.feeds.clear();
  await db.articles.clear();
  for (const [i, origin] of origins.entries()) {
    await addFeed({ url: 'https://' + origin + '.example/' + i, title: 'Feed ' + i,
      updateInterval: 30, lastFetchTime: Date.now(), lastFetchStatus: 'success', unreadCount: 0 });
  }
}

function refresh(force) {
  const [onMessage] = runtime.onMessage.addListener.mock.calls[0];
  return new Promise(resolve => {
    expect(onMessage({ type: 'UPDATE_ALL_FEEDS', force }, {}, resolve)).toBe(true);
  });
}

function fixture(delayMs, onFetch = () => {}) {
  const items = Array.from({length: 10}, (_, i) => '<item><title>Story ' + i + '</title><guid>' + i + '</guid></item>').join('');
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    onFetch(url);
    await new Promise(resolve => setTimeout(resolve, delayMs));
    return new Response('<rss><channel><title>Feed</title>' + items + '</channel></rss>');
  });
}

it('refreshes all recent subscriptions on manual request and persists the fetched articles', async () => {
  const delay = Number(process.env.RSS_FIXTURE_MS ?? 5);
  const repeats = Number(process.env.RSS_BENCH_RUNS ?? 1);
  const fetchFeed = fixture(delay);
  const samples = [];
  for (let i = 0; i < repeats; i++) {
    await resetFeeds(['one', 'two', 'three', 'four']);
    fetchFeed.mockClear();
    const start = performance.now();
    expect(await refresh(true)).toEqual({success: true});
    samples.push(performance.now() - start);
    expect(fetchFeed).toHaveBeenCalledTimes(4);
    expect(await db.articles.count()).toBe(40);
    expect(badge).toHaveBeenLastCalledWith({text: '40'});
  }
  if (process.env.RSS_BENCH_RUNS) process.stdout.write('Refresh timings (ms): ' + samples.map(ms => ms.toFixed(1)).join(', ') + '\n');
}, 60000);

it('recreates both alarms for any sequence of startup, install or upgrade', async () => {
  const groups = { startup: runtime.onStartup, install: runtime.onInstalled, update: runtime.onInstalled, chrome_update: runtime.onInstalled };
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom(...Object.keys(groups)), {minLength: 1, maxLength: 8}), async sequence => {
    for (const reason of sequence) {
      alarms.clear();
      for (const [handler] of groups[reason].addListener.mock.calls) await handler({ reason });
      expect(Object.fromEntries(alarms)).toEqual({feedUpdate: 15, dailyDigest: 1440});
    }
  }), {numRuns: 20});
});

it('forces recent feeds, skips them on schedule, and broadcasts once per coalesced batch', async () => {
  const fetchFeed = fixture(0);
  await fc.assert(fc.asyncProperty(fc.integer({min: 1, max: 6}), fc.integer({min: 1, max: 4}), async (count, callers) => {
    await resetFeeds(Array.from({length: count}, (_, i) => 'host' + i));
    fetchFeed.mockClear();
    runtime.sendMessage.mockClear();
    await refresh(false);
    expect(fetchFeed).not.toHaveBeenCalled();
    await Promise.all(Array.from({length: callers}, () => refresh(true)));
    expect(fetchFeed).toHaveBeenCalledTimes(count);
    expect(runtime.sendMessage.mock.calls).toEqual([[{type: 'FEEDS_UPDATED'}], [{type: 'FEEDS_UPDATED'}]]);
  }), {numRuns: 12});
});

it('keeps the same-origin pause and limits simultaneous requests to four', async () => {
  await resetFeeds(['shared', 'other', 'third', 'shared', 'fourth', 'fifth']);
  const starts = [];
  let active = 0;
  let peak = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    starts.push({host: new URL(url).host, time: performance.now()});
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 10));
    active--;
    return new Response('<rss><channel><title>Example</title></channel></rss>');
  });
  await refresh(true);
  expect(peak).toBeLessThanOrEqual(4);
  expect(peak).toBeGreaterThan(1);
  const shared = starts.filter(start => start.host === 'shared.example');
  expect(shared).toHaveLength(2);
  expect(shared[1].time - shared[0].time).toBeGreaterThanOrEqual(1000);
});

it('uses the current global interval for feeds added without an override', async () => {
  const settings = await getSettings();
  const request = fixture(0);
  await resetFeeds(['inherit']);
  await db.feeds.toCollection().modify({ updateInterval: 0, lastFetchTime: Date.now() - 15 * 60_000 });
  try {
    await updateSettings({ defaultUpdateInterval: 60 });
    await refresh(false);
    expect(request).not.toHaveBeenCalled();
    await updateSettings({ defaultUpdateInterval: 10 });
    await refresh(false);
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    await updateSettings({ defaultUpdateInterval: settings.defaultUpdateInterval });
  }
});

it('refreshes only selected feeds and exposes progress until the batch finishes', async () => {
  await resetFeeds(['chosen', 'other']);
  const feed = await db.feeds.where('url').equals('https://chosen.example/0').first();
  const [onMessage] = runtime.onMessage.addListener.mock.calls[0];
  const send = message => new Promise(resolve => onMessage(message, {}, resolve));
  let during;
  const request = fixture(0, () => {
    during = send({ type: 'GET_REFRESH_PROGRESS' });
  });
  const result = await send({ type: 'UPDATE_FEEDS', feedIds: [feed.id, feed.id] });
  expect(result.success).toBe(true);
  expect(request.mock.calls.map(([url]) => url)).toEqual([feed.url]);
  expect((await during).progress).toMatchObject({ completed: 0, total: 1, done: false });
  expect((await send({ type: 'GET_REFRESH_PROGRESS' })).progress).toBeNull();
});
