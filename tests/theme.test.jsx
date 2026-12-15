// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import React, { act } from 'react';
import ReactDOM from 'react-dom/client';
import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { db, getSettings, RSSDatabase } from '../src/lib/storage/db';
import { MainLayout } from '../src/components/layout/MainLayout';
import { useAppStore } from '../src/store';

vi.mock('../src/components/layout/ArticleList', () => ({ ArticleList: () => null }));
vi.mock('../src/components/layout/ArticleReader', () => ({ ArticleReader: () => null }));
vi.mock('../src/components/layout/DigestView', () => ({ DigestView: () => null }));
vi.mock('../src/components/layout/Sidebar', () => ({ Sidebar: () => null }));
vi.mock('../src/components/layout/Toolbar', () => ({ Toolbar: () => null }));

it('synchronizes saved themes in new and already-open pages and follows OS changes in auto mode (#3)', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('chrome', { runtime: {} });
  const media = new EventTarget();
  vi.stubGlobal('matchMedia', query => {
    expect(query).toBe('(prefers-color-scheme: dark)');
    return media;
  });
  const external = new RSSDatabase();
  const systemChangesTo = async value => {
    media.matches = value;
    await act(async () => media.dispatchEvent(Object.assign(new Event('change'), { matches: value })));
  };
  const host = document.body.appendChild(document.createElement('div'));
  host.id = 'root';
  const dark = () => document.documentElement.classList.contains('dark');
  const expectDark = value => vi.waitFor(() => expect(dark()).toBe(value), { interval: 5 });
  const shouldBeDark = (theme, systemDark) => theme === 'dark' || (theme === 'auto' && systemDark);
  try {
    // Capture the real options-page element exported to React by its entry point.
    const entry = { render: vi.fn() };
    const capture = vi.spyOn(ReactDOM, 'createRoot').mockReturnValueOnce(entry);
    try { await import('../src/pages/options/index'); } finally { capture.mockRestore(); }
    const optionsPage = entry.render.mock.calls[0][0];
    await getSettings();
    await external.open();
    await fc.assert(fc.asyncProperty(fc.constantFrom('auto', 'light', 'dark', 'classic'), fc.boolean(), async (theme, systemDark) => {
      media.matches = systemDark;
      const expected = shouldBeDark(theme, systemDark);
      const options = ReactDOM.createRoot(host);
      try {
        await act(async () => options.render(optionsPage));
        const select = await vi.waitFor(() => {
          const field = host.querySelector('option[value="auto"]')?.parentElement;
          expect(field).toBeTruthy();
          return field;
        });
        await act(async () => {
          select.value = theme;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await vi.waitFor(async () => expect((await getSettings()).theme).toBe(theme));
        await expectDark(expected);
      } finally { await act(async () => options.unmount()); }

      document.documentElement.classList.toggle('dark', !expected);
      const reopenedOptions = ReactDOM.createRoot(host);
      try {
        await act(async () => reopenedOptions.render(optionsPage));
        await expectDark(expected);
        await systemChangesTo(!systemDark);
        await expectDark(shouldBeDark(theme, !systemDark));
      } finally { await act(async () => reopenedOptions.unmount()); }
      media.matches = systemDark;

      // A new document starts with no theme state. Give it the opposite class
      // so the assertion requires the reader to actually apply persisted data.
      document.documentElement.classList.toggle('dark', !expected);
      useAppStore.setState({ settings: null });
      const reader = ReactDOM.createRoot(host);
      try {
        await act(async () => reader.render(<MainLayout />));
        await expectDark(expected);
        await systemChangesTo(!systemDark);
        const afterChange = shouldBeDark(theme, !systemDark);
        await expectDark(afterChange);
        // Separate Dexie connection emulates another extension page writing the same DB.
        await act(async () => {
          await external.settings.toCollection().modify({ theme: afterChange ? 'light' : 'dark' });
        });
        await expectDark(!afterChange);
      } finally { await act(async () => reader.unmount()); }
    }), { numRuns: 12, examples: [['light', true], ['dark', false], ['auto', true], ['auto', false]] });
  } finally {
    host.remove();
    document.documentElement.classList.remove('dark');
    external.close();
    await db.delete();
    vi.unstubAllGlobals();
  }
});
