// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  discoverFeedsForUrl,
  discoverFeedsFromHtml,
  normalizeFeedUrlForCompare,
} from './feed-discovery';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('normalizeFeedUrlForCompare', () => {
  it('normalizes scheme, host, trailing slash, and strips hash', () => {
    expect(normalizeFeedUrlForCompare('HTTPS://Example.COM/feed/#top')).toBe(
      'https://example.com/feed'
    );
    expect(normalizeFeedUrlForCompare('https://example.com/')).toBe('https://example.com/');
  });
});

describe('discoverFeedsFromHtml', () => {
  it('discovers Atom feeds from GitHub Releases HTML', () => {
    const html = `<!doctype html>
      <html>
        <head>
          <title>Releases · Michaelooo/chrome-rss</title>
          <link rel="alternate" type="application/atom+xml" title="chrome-rss Release Notes" href="https://github.com/Michaelooo/chrome-rss/releases.atom" />
          <link rel="alternate" type="application/atom+xml" title="chrome-rss Tags" href="/Michaelooo/chrome-rss/tags.atom" />
          <link rel="alternate" type="application/json" title="Ignored JSON" href="/releases.json" />
          <link rel="alternate" type="application/feed+json" title="Ignored JSON Feed" href="/feed.json" />
          <link rel="stylesheet" href="/style.css" />
        </head>
        <body></body>
      </html>`;

    expect(discoverFeedsFromHtml(html, 'https://github.com/Michaelooo/chrome-rss/releases')).toEqual([
      {
        url: 'https://github.com/Michaelooo/chrome-rss/releases.atom',
        title: 'chrome-rss Release Notes',
        type: 'atom',
      },
      {
        url: 'https://github.com/Michaelooo/chrome-rss/tags.atom',
        title: 'chrome-rss Tags',
        type: 'atom',
      },
    ]);
  });

  it('resolves relative links against <base href>, falls back to document title, and deduplicates', () => {
    const html = `<!doctype html>
      <html>
        <head>
          <base href="https://blog.example.com/sub/" />
          <title>Example Tech Blog</title>
          <link rel="alternate" type="application/rss+xml" href="rss.xml" />
          <link rel="alternate" type="application/rss+xml" title="Dup" href="https://blog.example.com/sub/rss.xml#ignored" />
          <link rel="alternate" type="application/xml" title="XML Feed" href="/feed.xml" />
          <link rel="alternate" type="application/xml" title="Sitemap" href="/sitemap.xml" />
        </head>
      </html>`;

    expect(discoverFeedsFromHtml(html, 'https://blog.example.com/')).toEqual([
      {
        url: 'https://blog.example.com/sub/rss.xml',
        title: 'Example Tech Blog',
        type: 'rss',
      },
      {
        url: 'https://blog.example.com/feed.xml',
        title: 'XML Feed',
        type: 'feed',
      },
    ]);
  });

  it('detects direct RSS and Atom XML documents', () => {
    const rssXml = '<?xml version="1.0"?><rss version="2.0"><channel><title><![CDATA[Direct RSS]]></title></channel></rss>';
    expect(discoverFeedsFromHtml(rssXml, 'https://example.com/feed', 'application/rss+xml')).toEqual([
      {
        url: 'https://example.com/feed',
        title: 'Direct RSS',
        type: 'rss',
      },
    ]);

    const atomXml = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Direct &amp; Atom</title></feed>';
    expect(discoverFeedsFromHtml(atomXml, 'https://example.com/atom.xml', 'text/plain')).toEqual([
      {
        url: 'https://example.com/atom.xml',
        title: 'Direct & Atom',
        type: 'atom',
      },
    ]);
  });

  it('ignores non-http(s) page URLs', () => {
    expect(
      discoverFeedsFromHtml(
        '<link rel="alternate" type="application/rss+xml" href="https://example.com/feed" />',
        'chrome://extensions/'
      )
    ).toEqual([]);
  });
});

describe('discoverFeedsForUrl', () => {
  it('returns [] immediately for non-http(s) URLs without calling fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect(await discoverFeedsForUrl('chrome-extension://abc/index.html')).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fetches HTML with no-referrer and skips binary responses', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        '<html><head><link rel="alternate" type="application/atom+xml" title="Releases" href="/Michaelooo/chrome-rss/releases.atom" /></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      )
    );

    const found = await discoverFeedsForUrl('https://github.com/Michaelooo/chrome-rss/releases');
    expect(found).toEqual([
      {
        url: 'https://github.com/Michaelooo/chrome-rss/releases.atom',
        title: 'Releases',
        type: 'atom',
      },
    ]);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://github.com/Michaelooo/chrome-rss/releases',
      expect.objectContaining({ referrerPolicy: 'no-referrer' })
    );

    fetchSpy.mockResolvedValueOnce(
      new Response('binary', { status: 200, headers: { 'Content-Type': 'image/png' } })
    );
    expect(await discoverFeedsForUrl('https://example.com/logo.png')).toEqual([]);
  });
});
