import { Readability } from '@mozilla/readability';
import { recoverLazyMedia, resolveArticleUrls, stripVisuallyHiddenElements } from '@/lib/content/media';
import { stripHtml } from '@/lib/utils';

/**
 * Detects the character encoding from an ArrayBuffer by inspecting HTTP Content-Type
 * and HTML meta tags, with fallback to UTF-8.
 */
function detectEncoding(buffer: ArrayBuffer, contentType: string): string {
  const charsetMatch = /charset=([^\s;]+)/i.exec(contentType);
  let encoding = charsetMatch?.[1] ?? 'utf-8';

  // Sniff the first 2 KB for meta charset declarations
  const sniff = new TextDecoder('utf-8', { fatal: false }).decode(buffer.slice(0, 2048));
  const metaCharset =
    /charset=["']?([^\s"';>]+)/i.exec(sniff)?.[1] ??
    /<meta[^>]+http-equiv=["']?content-type["'][^>]+content=["'][^"']*charset=([^\s"';>]+)/i.exec(sniff)?.[1];
  if (metaCharset) {
    encoding = metaCharset;
  }

  // Normalize common CJK encoding aliases that TextDecoder doesn't accept directly
  const enc = encoding.toLowerCase().trim();
  if (enc === 'gbk' || enc === 'gb2312' || enc === 'gb_2312-80') return 'gb18030';
  return enc || 'utf-8';
}

/**
 * Fetches the full article content from the given URL using @mozilla/readability
 * to extract only the main article body, stripping ads, navigation and boilerplate.
 * Returns cleaned inner HTML.
 */
const FULL_CONTENT_TIMEOUT_MS = 20_000;
const HELLOGITHUB_PERIODICAL_PATTERN = /^https?:\/\/(?:www\.)?hellogithub\.com\/periodical\/volume\/\d+(?:[/?#]|$)/i;
const AUTO_FULL_CONTENT_BLOCKED_HOSTS = [
  'weixin.sogou.com',
  'plink.anyfeeder.com',
  'wechat2rss.bestblogs.dev',
];

const GITHUB_RELEASE_TAG_PATH_PATTERN = /^\/[^/]+\/[^/]+\/releases\/tag\/[^/]+(?:\/|$)/i;

export function isHelloGitHubPeriodicalUrl(url: string): boolean {
  return HELLOGITHUB_PERIODICAL_PATTERN.test(url.trim());
}

function isGitHubReleaseTagUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return (
      parsed.hostname.toLowerCase() === 'github.com' &&
      GITHUB_RELEASE_TAG_PATH_PATTERN.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function isAutoFullContentBlockedUrl(url?: string): boolean {
  if (!url) return true;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return true;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'github.com' &&
    GITHUB_RELEASE_TAG_PATH_PATTERN.test(parsed.pathname)
  ) {
    return true;
  }
  return AUTO_FULL_CONTENT_BLOCKED_HOSTS.some(
    domain => host === domain || host.endsWith(`.${domain}`)
  );
}

function stripNonArticleNoise(doc: Document): void {
  doc
    .querySelectorAll('dialog, details-dialog, template, [hidden], [role="dialog"], [role="alertdialog"]')
    .forEach(el => el.remove());

  doc.querySelectorAll('[aria-hidden="true"]').forEach(el => {
    if (!el.querySelector('article, main')) {
      el.remove();
    }
  });
}

function tryExtractGitHubRelease(doc: Document, url: string): string | null {
  if (!isGitHubReleaseTagUrl(url)) return null;
  const selectors = [
    '[data-test-selector="body-content"] .markdown-body',
    '.release-body .markdown-body',
    'main .markdown-body',
  ];
  for (const selector of selectors) {
    const el = doc.querySelector<HTMLElement>(selector);
    if (el && (el.textContent || '').trim().length > 0) {
      return el.innerHTML;
    }
  }
  return null;
}

function normalizeForOverlap(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function extractOverlapTokens(text: string, maxTokens = 80): string[] {
  const seen = new Set<string>();
  const latinMatches = text.toLowerCase().match(/[a-z0-9]{4,}/g) || [];
  for (const token of latinMatches) {
    seen.add(token);
    if (seen.size >= maxTokens) return Array.from(seen);
  }
  const cjkRuns = text.match(/[\u3400-\u9fff]{2,}/g) || [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i += 1) {
      seen.add(run.slice(i, i + 2));
      if (seen.size >= maxTokens) return Array.from(seen);
    }
  }
  return Array.from(seen);
}

export function shouldAcceptAutoFullContent(
  existingHtml: string | undefined,
  fetchedHtml: string
): boolean {
  const existingText = stripHtml(existingHtml || '').trim();
  const fetchedText = stripHtml(fetchedHtml || '').trim();

  if (!fetchedText) return false;
  if (existingText.length < 80) {
    return fetchedText.length >= Math.min(40, existingText.length);
  }

  // Guard 1: reject dramatic truncation when RSS already has substantial content
  if (existingText.length >= 200 && fetchedText.length < existingText.length * 0.5) {
    return false;
  }

  // Guard 2: require meaningful text overlap with existing RSS text to reject nav/dialog/login-wall noise
  const existingNorm = normalizeForOverlap(existingText);
  const fetchedNorm = normalizeForOverlap(fetchedText);
  if (existingNorm.length >= 40) {
    const shingleLen = 8;
    let shingleHits = 0;
    if (existingNorm.length >= shingleLen) {
      const maxShingles = 12;
      const maxStart = existingNorm.length - shingleLen;
      const step = Math.max(1, Math.floor(maxStart / Math.max(1, maxShingles - 1)));
      for (let i = 0; i <= maxStart; i += step) {
        if (fetchedNorm.includes(existingNorm.slice(i, i + shingleLen))) {
          shingleHits += 1;
        }
      }
    }

    const tokens = extractOverlapTokens(existingText, 80);
    const fetchedLower = fetchedText.toLowerCase();
    const tokenHits = tokens.filter(token => fetchedLower.includes(token)).length;
    const tokenOverlap = tokens.length > 0 ? tokenHits / tokens.length : 0;

    if (shingleHits === 0 && tokenOverlap < 0.15) {
      return false;
    }
  }

  return true;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCompactCount(value: number): string {
  if (value >= 10_000) {
    const num = (value / 10_000).toFixed(1).replace(/\.0$/, '');
    return `${num}w`;
  }
  if (value >= 1000) {
    const num = (value / 1000).toFixed(1).replace(/\.0$/, '');
    return `${num}k`;
  }
  return String(Math.round(value));
}

interface HelloGitHubVolumeItem {
  name?: string;
  full_name?: string;
  description?: string;
  github_url?: string;
  stars?: number;
  forks?: number;
  image_path?: string | null;
}

interface HelloGitHubVolumeCategory {
  category_name?: string;
  items?: HelloGitHubVolumeItem[];
}

function tryExtractHelloGitHubPeriodical(doc: Document, url: string): string | null {
  if (!isHelloGitHubPeriodicalUrl(url)) return null;

  const nextDataEl = doc.querySelector('script#__NEXT_DATA__');
  if (!nextDataEl?.textContent) return null;

  let volume: { current_num?: number | string; data?: HelloGitHubVolumeCategory[] } | undefined;
  try {
    const parsed = JSON.parse(nextDataEl.textContent) as {
      props?: { pageProps?: { volume?: { current_num?: number | string; data?: HelloGitHubVolumeCategory[] } } };
    };
    volume = parsed.props?.pageProps?.volume;
  } catch {
    return null;
  }

  if (!volume || !Array.isArray(volume.data) || volume.data.length === 0) {
    return null;
  }

  // Index existing DOM <img> URLs by pathname so CDN suffixes like `.gif!gif` are preserved
  const domImgByPath = new Map<string, string>();
  doc.querySelectorAll<HTMLImageElement>('img[src]').forEach(img => {
    const src = img.getAttribute('src');
    if (!src) return;
    try {
      const parsed = new URL(src, url);
      domImgByPath.set(parsed.pathname, parsed.href);
    } catch {
      // ignore invalid URLs
    }
  });

  const sections: string[] = [];
  let projectIndex = 0;

  for (const category of volume.data) {
    const items = Array.isArray(category.items) ? category.items : [];
    if (items.length === 0) continue;

    const categoryTitle = category.category_name?.trim() || '项目推荐';
    const itemHtmlParts: string[] = [];

    for (const item of items) {
      projectIndex += 1;
      const displayName = (item.name || item.full_name || '').trim();
      if (!displayName) continue;

      const headingContent = item.github_url
        ? `<a href="${escapeHtml(item.github_url)}">${escapeHtml(displayName)}</a>`
        : escapeHtml(displayName);
      const heading = `<h3>${projectIndex}、 ${headingContent}</h3>`;

      const metaSpans: string[] = [];
      if (typeof item.stars === 'number') {
        metaSpans.push(`<span>★ Star ${escapeHtml(formatCompactCount(item.stars))}</span>`);
      }
      if (typeof item.forks === 'number') {
        metaSpans.push(`<span>Fork ${escapeHtml(formatCompactCount(item.forks))}</span>`);
      }
      if (item.full_name) {
        metaSpans.push(
          `<span><a href="https://hellogithub.com/repository/${encodeURI(item.full_name)}">HelloGitHub 详情</a></span>`
        );
      }
      const metaRow = metaSpans.length > 0 ? `<p class="article-meta-row">${metaSpans.join('')}</p>` : '';

      const descParagraphs = (item.description || '')
        .trim()
        .split(/\n+/)
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => `<p>${escapeHtml(line)}</p>`)
        .join('');

      let figureHtml = '';
      if (item.image_path) {
        let imgUrl: string;
        if (/^https?:\/\//i.test(item.image_path)) {
          imgUrl = item.image_path;
        } else {
          const normalizedPath = item.image_path.startsWith('/') ? item.image_path : `/${item.image_path}`;
          imgUrl =
            domImgByPath.get(normalizedPath) ??
            `https://img.hellogithub.com${normalizedPath}${normalizedPath.endsWith('.gif') ? '!gif' : ''}`;
        }
        figureHtml = `<figure><img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(displayName)}" /></figure>`;
      }

      itemHtmlParts.push(`${heading}${metaRow}${descParagraphs}${figureHtml}`);
    }

    if (itemHtmlParts.length > 0) {
      sections.push(`<h2>${escapeHtml(categoryTitle)}</h2>${itemHtmlParts.join('')}`);
    }
  }

  if (sections.length === 0) return null;

  const volumeAttr = escapeHtml(String(volume.current_num ?? ''));
  return `<div class="hg-periodical" data-hg-volume="${volumeAttr}">${sections.join('')}</div>`;
}

export async function fetchFullContent(
  url: string,
  options?: { credentials?: RequestCredentials }
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FULL_CONTENT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'text/html,application/xhtml+xml' },
      credentials: options?.credentials ?? 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('抓取全文超时，请稍后重试');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }

  const buffer = await response.arrayBuffer();
  const encoding = detectEncoding(buffer, response.headers.get('content-type') ?? '');

  let html: string;
  try {
    html = new TextDecoder(encoding).decode(buffer);
  } catch {
    html = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  // Resolve the effective base URL (honours <base href> if present)
  const baseHref = doc.querySelector('base[href]')?.getAttribute('href');
  const resolvedBase = baseHref ? new URL(baseHref, url).href : url;

  // Set the document URL so Readability can resolve relative links internally
  Object.defineProperty(doc, 'documentURI', { value: resolvedBase, configurable: true });
  Object.defineProperty(doc, 'baseURI', { value: resolvedBase, configurable: true });

  // Restore lazy-loaded media before Readability removes source-specific attributes.
  recoverLazyMedia(doc);
  resolveArticleUrls(doc, resolvedBase);

  const structuredHtml = tryExtractHelloGitHubPeriodical(doc, resolvedBase);
  if (structuredHtml) {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = structuredHtml;
    resolveArticleUrls(wrapper, resolvedBase);
    return wrapper.innerHTML;
  }

  stripNonArticleNoise(doc);
  stripVisuallyHiddenElements(doc);

  const releaseHtml = tryExtractGitHubRelease(doc, resolvedBase);
  if (releaseHtml) {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = releaseHtml;
    resolveArticleUrls(wrapper, resolvedBase);
    return wrapper.innerHTML;
  }

  const reader = new Readability(doc, { keepClasses: false });
  const article = reader.parse();

  if (!article || !article.content) {
    throw new Error('Readability could not extract article content');
  }

  // Readability returns a self-contained HTML fragment; resolve any remaining relative URLs
  const wrapper = document.createElement('div');
  wrapper.innerHTML = article.content;
  resolveArticleUrls(wrapper, resolvedBase);

  return wrapper.innerHTML;
}
