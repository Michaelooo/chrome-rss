import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export const GITHUB_REPO_URL = 'https://github.com/Michaelooo/chrome-rss';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
};

const STRIP_NON_TEXT_BLOCKS = /<!--[\s\S]*?-->|<(script|style|noscript|template|svg)[^>]*>[\s\S]*?<\/\1>/gi;
const STRIP_TAGS = /<[^>]+>/g;
const HTML_ENTITY_REGEX = /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g;
const WHITESPACE_REGEX = /\s+/g;
const IMG_TAG_REGEX = /<img\b[^>]*>/gi;
const ATTR_REGEX = /\b(data-src|data-original|data-lazy-src|src|width|height|id|class)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const PLACEHOLDER_IMG_REGEX = /(?:spacer|transparent|blank|placeholder|pixel|1x1|tracking|beacon)(?:[-_./?]|$)/i;
const SAFE_IMG_PROTOCOL_REGEX = /^(?:https?:|\/|\.\/|\.\.\/)/i;
const PIXEL_DIMENSION_REGEX = /^(\d+(?:\.\d+)?)(?:px)?$/i;
const JINTIANKANSHA_PROXY_HOST_REGEX = /^img\d*\.jintiankansha\.me$/i;
const WECHAT_IMAGE_HOST_REGEX = /(?:^|\.)(?:qpic|qlogo)\.cn$/i;

export function normalizeImageUrl(rawUrl: string): string {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return rawUrl;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  if (JINTIANKANSHA_PROXY_HOST_REGEX.test(parsed.hostname) && parsed.pathname === '/get') {
    const rawMatch = parsed.search.match(/(?:\?|&)src=(.+)$/i);
    let candidate = rawMatch ? rawMatch[1] : null;
    if (!candidate || !/^https?:\/\//i.test(candidate)) {
      candidate = parsed.searchParams.get('src');
    }
    if (candidate) {
      try {
        const inner = new URL(candidate);
        if (inner.protocol === 'http:' || inner.protocol === 'https:') {
          parsed = inner;
        }
      } catch {
        // Keep original URL if embedded src is malformed
      }
    }
  } else if (parsed.pathname.replace(/\/+$/, '') === '/img-proxy') {
    const candidate = parsed.searchParams.get('u');
    if (candidate) {
      try {
        const inner = new URL(candidate);
        if (
          (inner.protocol === 'http:' || inner.protocol === 'https:') &&
          WECHAT_IMAGE_HOST_REGEX.test(inner.hostname)
        ) {
          parsed = inner;
        }
      } catch {
        // Keep original URL if embedded u param is malformed
      }
    }
  }

  if (parsed.protocol === 'http:' && WECHAT_IMAGE_HOST_REGEX.test(parsed.hostname)) {
    parsed.protocol = 'https:';
  }

  return parsed.href;
}

export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input;
  return input.replace(HTML_ENTITY_REGEX, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = parseInt(entity.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    if (entity.startsWith('#')) {
      const code = parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/**
 * Pure zero-DOM HTML-to-text converter.
 * Never allocates DOM nodes or triggers hidden <img> network requests.
 */
export function stripHtml(html: string): string {
  if (!html) return '';
  if (!html.includes('<') && !html.includes('&')) {
    return html.replace(WHITESPACE_REGEX, ' ').trim();
  }
  const withoutBlocks = html.replace(STRIP_NON_TEXT_BLOCKS, ' ');
  const withoutTags = withoutBlocks.replace(STRIP_TAGS, ' ');
  return decodeHtmlEntities(withoutTags).replace(WHITESPACE_REGEX, ' ').trim();
}

export function extractExcerpt(html: string, maxLength = 180): string {
  if (!html) return '';
  // Slice bounded prefix before stripping so 500KB articles stay O(1)
  const sliceLength = Math.max(4000, maxLength * 16);
  const sample = html.length > sliceLength ? html.slice(0, sliceLength) : html;
  return truncateText(stripHtml(sample), maxLength);
}

export function extractFirstImageUrl(html: string, baseUrl?: string): string | undefined {
  if (!html || !html.includes('<img')) return undefined;
  const sample = html.length > 16_000 ? html.slice(0, 16_000) : html;
  IMG_TAG_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = IMG_TAG_REGEX.exec(sample))) {
    const tag = match[0];
    const attrs: Record<string, string> = {};
    ATTR_REGEX.lastIndex = 0;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = ATTR_REGEX.exec(tag))) {
      const key = attrMatch[1].toLowerCase();
      const val = (attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '').trim();
      if (val) attrs[key] = decodeHtmlEntities(val);
    }

    const widthMatch = attrs.width ? attrs.width.match(PIXEL_DIMENSION_REGEX) : null;
    const heightMatch = attrs.height ? attrs.height.match(PIXEL_DIMENSION_REGEX) : null;
    const width = widthMatch ? parseFloat(widthMatch[1]) : NaN;
    const height = heightMatch ? parseFloat(heightMatch[1]) : NaN;
    if ((Number.isFinite(width) && width > 0 && width <= 4) || (Number.isFinite(height) && height > 0 && height <= 4)) {
      continue;
    }

    const shareMediaPattern = /^(?:wx|wechat)[_-]?(?:img|image|logo|share|thumb|pic)$/i;
    const isHiddenShareImg =
      (attrs.id && shareMediaPattern.test(attrs.id)) ||
      (attrs.class && attrs.class.split(/\s+/).some(cls => shareMediaPattern.test(cls)));
    if (isHiddenShareImg) {
      continue;
    }

    const candidates = [attrs['data-src'], attrs['data-original'], attrs['data-lazy-src'], attrs.src].filter(Boolean);
    for (const candidate of candidates) {
      if (!candidate) continue;
      if (/^data:image\/gif;base64,R0lGODlhAQABA/i.test(candidate)) continue;
      if (PLACEHOLDER_IMG_REGEX.test(candidate)) continue;
      if (!SAFE_IMG_PROTOCOL_REGEX.test(candidate)) continue;

      if (/^https?:/i.test(candidate)) {
        return normalizeImageUrl(candidate);
      }
      if (baseUrl) {
        try {
          const resolved = new URL(candidate, baseUrl);
          if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
            return normalizeImageUrl(resolved.href);
          }
        } catch {
          // ignore malformed URL
        }
      }
    }
  }
  return undefined;
}

export function getLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getStartOfLocalDay(date: Date = new Date()): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function estimateReadingMinutes(textLength: number, isCjk?: boolean): number {
  if (textLength <= 0) return 1;
  const charsPerMinute = isCjk === false ? 1100 : 420;
  return Math.max(1, Math.round(textLength / charsPerMinute));
}

export function isMostlyCjk(text: string): boolean {
  if (!text) return false;
  const sample = text.slice(0, 400);
  const cjkCount = (sample.match(/[㐀-鿿]/g) || []).length;
  return cjkCount > sample.length * 0.15;
}

function resolveLocale(locale?: string): 'zh' | 'en' {
  if (locale) {
    return locale.toLowerCase().startsWith('en') ? 'en' : 'zh';
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem('rss-reader-language');
      if (stored) return stored.toLowerCase().startsWith('en') ? 'en' : 'zh';
    }
  } catch {
    // ignore storage errors
  }
  return 'zh';
}

export function formatDate(timestamp: number, locale?: string): string {
  const date = new Date(timestamp);
  const diff = Math.max(0, Date.now() - date.getTime());
  const lang = resolveLocale(locale);

  if (diff < 60 * 1000) {
    return lang === 'zh' ? '刚刚' : 'Just now';
  }

  if (diff < 60 * 60 * 1000) {
    const minutes = Math.floor(diff / (60 * 1000));
    return lang === 'zh' ? `${minutes} 分钟前` : `${minutes}m ago`;
  }

  if (diff < 24 * 60 * 60 * 1000) {
    const hours = Math.floor(diff / (60 * 60 * 1000));
    return lang === 'zh' ? `${hours} 小时前` : `${hours}h ago`;
  }

  if (diff < 7 * 24 * 60 * 60 * 1000) {
    const days = Math.floor(diff / (24 * 60 * 60 * 1000));
    return lang === 'zh' ? `${days} 天前` : `${days}d ago`;
  }

  return date.toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-US', {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
}

export function formatRelativeTime(timestamp: number, locale?: string): string {
  return formatDate(timestamp, locale);
}

export function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength) + '...';
}

export class LruCache<K, V> {
  private readonly map = new Map<K, V>();

  constructor(private readonly maxEntries: number) {}

  get(key: K): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, value);
  }

  has(key: K): boolean {
    return this.map.has(key);
  }

  delete(key: K): boolean {
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}
