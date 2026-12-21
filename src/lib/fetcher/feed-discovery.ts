import { decodeHtmlEntities } from '@/lib/utils';

export interface DiscoveredFeed {
  url: string;
  title: string;
  type: 'rss' | 'atom' | 'feed';
}

const FEED_DISCOVERY_TIMEOUT_MS = 8_000;
const FEED_XML_CONTENT_TYPE_PATTERN = /(?:rss|atom|rdf)\+xml/i;
const ALTERNATE_FEED_TYPE_PATTERN = /^(?:application|text)\/(?:rss|atom|rdf)\+xml\b/i;
const GENERIC_XML_TYPE_PATTERN = /^(?:application|text)\/xml\b/i;
const FEED_PATH_HINT_PATTERN = /(?:^|\/)(?:rss|feed|atom)(?:\/|\.(?:rss|atom|xml))?$|\.(?:rss|atom)$/i;
const NON_TEXT_CONTENT_TYPE_PATTERN = /^(?:image\/|video\/|audio\/|application\/pdf|application\/octet-stream|application\/zip)/i;
const XML_PROLOG_STRIP_PATTERN = /^(?:\uFEFF)?(?:\s|<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->)*/i;
const XML_TITLE_PATTERN = /<title(?:\s[^>]*)?>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))<\/title>/i;

export function normalizeFeedUrlForCompare(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    parsed.hash = '';
    const protocol = parsed.protocol.toLowerCase();
    const host = parsed.host.toLowerCase();
    let pathname = parsed.pathname;
    if (pathname.length > 1 && pathname.endsWith('/')) {
      pathname = pathname.slice(0, -1);
    }
    return `${protocol}//${host}${pathname}${parsed.search}`;
  } catch {
    return trimmed;
  }
}

function isHttpUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function extractXmlFeedTitle(xml: string, fallback: string): string {
  const match = xml.match(XML_TITLE_PATTERN);
  const raw = match ? (match[1] ?? match[2] ?? '') : '';
  const cleaned = decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim();
  return cleaned || fallback;
}

function detectDirectFeedType(content: string, contentType: string): DiscoveredFeed['type'] | null {
  if (/atom\+xml/i.test(contentType)) return 'atom';
  if (/(?:rss|rdf)\+xml/i.test(contentType)) return 'rss';

  const stripped = content.replace(XML_PROLOG_STRIP_PATTERN, '');
  if (/^<feed(?:\s|>)/i.test(stripped)) return 'atom';
  if (/^<(?:rss|rdf:rdf)(?:\s|>)/i.test(stripped)) return 'rss';

  if (FEED_XML_CONTENT_TYPE_PATTERN.test(contentType)) return 'feed';
  return null;
}

function classifyLinkFeedType(mimeType: string, resolvedUrl: URL): DiscoveredFeed['type'] | null {
  const normalizedType = mimeType.trim().toLowerCase();
  if (normalizedType.includes('feed+json')) return null;

  if (ALTERNATE_FEED_TYPE_PATTERN.test(normalizedType)) {
    if (normalizedType.includes('atom')) return 'atom';
    if (normalizedType.includes('rss') || normalizedType.includes('rdf')) return 'rss';
    return 'feed';
  }

  if (GENERIC_XML_TYPE_PATTERN.test(normalizedType) && FEED_PATH_HINT_PATTERN.test(resolvedUrl.pathname)) {
    if (resolvedUrl.pathname.toLowerCase().includes('atom')) return 'atom';
    if (resolvedUrl.pathname.toLowerCase().includes('rss')) return 'rss';
    return 'feed';
  }

  return null;
}

export function discoverFeedsFromHtml(
  html: string,
  pageUrl: string,
  contentType = ''
): DiscoveredFeed[] {
  if (!html || !isHttpUrl(pageUrl)) return [];

  let pageParsed: URL;
  try {
    pageParsed = new URL(pageUrl);
  } catch {
    return [];
  }

  const directType = detectDirectFeedType(html, contentType);
  if (directType) {
    return [
      {
        url: pageParsed.href,
        title: extractXmlFeedTitle(html, pageParsed.hostname),
        type: directType,
      },
    ];
  }

  if (typeof DOMParser === 'undefined') return [];

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const baseHref = doc.querySelector('base[href]')?.getAttribute('href')?.trim();
  let effectiveBase = pageParsed.href;
  if (baseHref) {
    try {
      const resolvedBase = new URL(baseHref, pageParsed.href);
      if (resolvedBase.protocol === 'http:' || resolvedBase.protocol === 'https:') {
        effectiveBase = resolvedBase.href;
      }
    } catch {
      // Fall back to pageUrl if <base> is malformed
    }
  }

  const pageTitle = doc.title?.replace(/\s+/g, ' ').trim();
  const seen = new Set<string>();
  const discovered: DiscoveredFeed[] = [];

  doc.querySelectorAll<HTMLLinkElement>('link[href]').forEach(link => {
    const relTokens = (link.getAttribute('rel') || '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!relTokens.includes('alternate')) return;

    const rawHref = link.getAttribute('href')?.trim();
    if (!rawHref) return;

    let resolved: URL;
    try {
      resolved = new URL(rawHref, effectiveBase);
    } catch {
      return;
    }

    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;

    const feedType = classifyLinkFeedType(link.getAttribute('type') || '', resolved);
    if (!feedType) return;

    const dedupeKey = normalizeFeedUrlForCompare(resolved.href);
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    const rawTitle = link.getAttribute('title')?.replace(/\s+/g, ' ').trim();
    const title = rawTitle ? decodeHtmlEntities(rawTitle) : pageTitle || resolved.hostname;

    discovered.push({
      url: resolved.href,
      title,
      type: feedType,
    });
  });

  return discovered;
}

export async function discoverFeedsForUrl(
  pageUrl: string,
  externalSignal?: AbortSignal
): Promise<DiscoveredFeed[]> {
  if (!isHttpUrl(pageUrl)) return [];

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FEED_DISCOVERY_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timeoutId);
      return [];
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const response = await fetch(pageUrl, {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/rss+xml,application/atom+xml,application/xml;q=0.9',
      },
      referrerPolicy: 'no-referrer',
      redirect: 'follow',
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (NON_TEXT_CONTENT_TYPE_PATTERN.test(contentType)) {
      return [];
    }

    const body = await response.text();
    const finalUrl = response.url && isHttpUrl(response.url) ? response.url : pageUrl;
    return discoverFeedsFromHtml(body, finalUrl, contentType);
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}
