import { normalizeImageUrl } from '@/lib/utils';

const LAZY_SRC_ATTRIBUTES = [
  'data-src',
  'data-original',
  'data-lazy-src',
  'data-url',
  'data-image',
  'data-flickity-lazyload',
  'data-actualsrc',
  'data-original-src',
  'data-origin-src',
  'data-lazy',
  'data-echo',
  'data-src-retina',
];

const LAZY_SRCSET_ATTRIBUTES = [
  'data-srcset',
  'data-lazy-srcset',
  'data-original-set',
];

const PLACEHOLDER_PATTERN = /(?:spacer|transparent|blank|placeholder)(?:[-_.]|$)/i;
const TRACKING_PIXEL_URL_PATTERN =
  /(?:feedburner\.com\/~(?:r|ff)\/|pixel\.wp\.com|stat\.medium\.com|feeds\.feedburner\.com|\/pixel\.(?:gif|png)(?:$|\?))/i;
const ZERO_LENGTH_PATTERN = /^0(?:\.0+)?(?:px|em|rem|%|pt|vw|vh)?$/i;
const HIDDEN_SHARE_MEDIA_TOKEN_PATTERN =
  /^(?:wx|wechat)[_-]?(?:img|image|logo|share|thumb|pic)$/i;
const EMPTY_WRAPPER_TAGS = new Set(['A', 'P', 'FIGURE', 'DIV', 'SPAN']);

export function isZeroSizedHiddenStyle(styleAttr: string | null): boolean {
  if (!styleAttr) return false;
  const declarations = new Map<string, string>();
  for (const part of styleAttr.split(';')) {
    const colonIdx = part.indexOf(':');
    if (colonIdx <= 0) continue;
    const prop = part.slice(0, colonIdx).trim().toLowerCase();
    const rawVal = part.slice(colonIdx + 1).trim().toLowerCase().replace(/\s*!important\s*$/i, '').trim();
    if (prop && rawVal) {
      declarations.set(prop, rawVal);
    }
  }

  const width = declarations.get('width');
  const height = declarations.get('height');
  if (!width || !height || !ZERO_LENGTH_PATTERN.test(width) || !ZERO_LENGTH_PATTERN.test(height)) {
    return false;
  }

  const overflow = declarations.get('overflow');
  const overflowX = declarations.get('overflow-x');
  const overflowY = declarations.get('overflow-y');
  const isOverflowHidden = (val: string | undefined) => val === 'hidden' || val === 'clip';

  return (
    isOverflowHidden(overflow) ||
    (isOverflowHidden(overflowX) && isOverflowHidden(overflowY))
  );
}

function isHiddenShareMediaElement(element: Element): boolean {
  const id = element.id.trim();
  if (id && HIDDEN_SHARE_MEDIA_TOKEN_PATTERN.test(id)) {
    return true;
  }
  for (const cls of Array.from(element.classList)) {
    if (HIDDEN_SHARE_MEDIA_TOKEN_PATTERN.test(cls)) {
      return true;
    }
  }
  return false;
}

export function stripVisuallyHiddenElements(container: ParentNode): number {
  let removed = 0;

  container.querySelectorAll<HTMLElement>('[style]').forEach(el => {
    if (!container.contains(el)) return;
    if (isZeroSizedHiddenStyle(el.getAttribute('style'))) {
      el.remove();
      removed += 1;
    }
  });

  container.querySelectorAll<HTMLImageElement>('img').forEach(img => {
    if (!container.contains(img)) return;
    if (!isHiddenShareMediaElement(img)) return;

    const parent = img.parentElement;
    img.remove();
    removed += 1;

    if (parent && EMPTY_WRAPPER_TAGS.has(parent.tagName) && !hasTextOrElements(parent)) {
      parent.remove();
    }
  });

  return removed;
}

function isPlaceholderSource(src: string | null): boolean {
  if (!src) return true;
  const normalized = src.trim();
  if (!normalized) return true;
  if (PLACEHOLDER_PATTERN.test(normalized)) return true;
  if (/^data:image\/svg\+xml/i.test(normalized)) return true;
  if (/^data:image\/(?:gif|png|webp);base64,/i.test(normalized) && normalized.length < 220) {
    return true;
  }
  return false;
}

function hasTextOrElements(element: Element): boolean {
  if ((element.textContent || '').trim().length > 0) return true;
  return element.children.length > 0;
}

export function removeTrackingPixels(container: ParentNode): number {
  let removed = 0;
  const dimensionPattern = /^(\d+(?:\.\d+)?)(?:px)?$/i;
  container.querySelectorAll<HTMLImageElement>('img').forEach(img => {
    const widthMatch = img.getAttribute('width')?.trim().match(dimensionPattern);
    const heightMatch = img.getAttribute('height')?.trim().match(dimensionPattern);
    const w = widthMatch ? parseFloat(widthMatch[1]) : NaN;
    const h = heightMatch ? parseFloat(heightMatch[1]) : NaN;
    const isOneByOne = !Number.isNaN(w) && !Number.isNaN(h) && w <= 1 && h <= 1;

    const src = img.getAttribute('src')?.trim() || '';
    const isBeaconUrl = !!src && TRACKING_PIXEL_URL_PATTERN.test(src);

    if (!isOneByOne && !isBeaconUrl) return;

    const parent = img.parentElement;
    img.remove();
    removed += 1;

    if (parent && parent.tagName === 'A' && !hasTextOrElements(parent)) {
      parent.remove();
    }
  });
  return removed;
}

function firstAttribute(element: Element, attributes: string[]): string | null {
  for (const attribute of attributes) {
    const value = element.getAttribute(attribute)?.trim();
    if (value) return value;
  }
  return null;
}

function resolveUrl(value: string, baseUrl: string): string {
  if (/^(?:data:|blob:|#)/i.test(value)) return value;
  return new URL(value, baseUrl).href;
}

function resolveSrcset(value: string, baseUrl?: string): string {
  return value
    .split(',')
    .map(candidate => {
      const parts = candidate.trim().split(/\s+/);
      if (!parts[0]) return '';
      try {
        const resolved = baseUrl ? resolveUrl(parts[0], baseUrl) : parts[0];
        parts[0] = normalizeImageUrl(resolved);
      } catch {
        return candidate.trim();
      }
      return parts.join(' ');
    })
    .filter(Boolean)
    .join(', ');
}

export interface MediaRecoveryStats {
  imageCount: number;
  restoredImageCount: number;
}

export function recoverLazyMedia(container: ParentNode): MediaRecoveryStats {
  let restoredImageCount = 0;

  container.querySelectorAll<HTMLImageElement>('img').forEach(image => {
    const currentSrc = image.getAttribute('src');
    const lazySrc = firstAttribute(image, LAZY_SRC_ATTRIBUTES);
    if (lazySrc && isPlaceholderSource(currentSrc)) {
      image.setAttribute('src', lazySrc);
      restoredImageCount += 1;
    }

    if (!image.getAttribute('srcset')) {
      const lazySrcset = firstAttribute(image, LAZY_SRCSET_ATTRIBUTES);
      if (lazySrcset) {
        image.setAttribute('srcset', lazySrcset);
        restoredImageCount += 1;
      }
    }
  });

  container.querySelectorAll<HTMLSourceElement>('picture source').forEach(source => {
    if (!source.getAttribute('srcset')) {
      const lazySrcset = firstAttribute(source, LAZY_SRCSET_ATTRIBUTES);
      if (lazySrcset) source.setAttribute('srcset', lazySrcset);
    }
    if (!source.getAttribute('src')) {
      const lazySrc = firstAttribute(source, LAZY_SRC_ATTRIBUTES);
      if (lazySrc) source.setAttribute('src', lazySrc);
    }
  });

  container.querySelectorAll<HTMLElement>('noscript').forEach(noscript => {
    const template = document.createElement('template');
    template.innerHTML = noscript.textContent || '';
    const replacement = template.content.querySelector('picture, img');
    if (!replacement) return;

    const previous = noscript.previousElementSibling;
    if (previous instanceof HTMLImageElement && isPlaceholderSource(previous.getAttribute('src'))) {
      previous.replaceWith(replacement);
      restoredImageCount += 1;
    } else if (!previous?.matches('picture, img')) {
      noscript.before(replacement);
      restoredImageCount += 1;
    }
    noscript.remove();
  });

  return {
    imageCount: container.querySelectorAll('img').length,
    restoredImageCount,
  };
}

export function resolveArticleUrls(container: ParentNode, baseUrl: string): void {
  container.querySelectorAll<HTMLElement>('[src], [href], [poster]').forEach(element => {
    for (const attribute of ['src', 'href', 'poster']) {
      const value = element.getAttribute(attribute);
      if (!value || (attribute === 'href' && value.startsWith('#'))) continue;
      try {
        let resolved = resolveUrl(value, baseUrl);
        if (
          attribute === 'poster' ||
          (attribute === 'src' && (element.tagName === 'IMG' || element.tagName === 'SOURCE'))
        ) {
          resolved = normalizeImageUrl(resolved);
        }
        element.setAttribute(attribute, resolved);
      } catch {
        element.removeAttribute(attribute);
      }
    }
  });

  container.querySelectorAll<HTMLElement>('[srcset]').forEach(element => {
    const srcset = element.getAttribute('srcset');
    if (srcset) element.setAttribute('srcset', resolveSrcset(srcset, baseUrl));
  });
}

export function normalizeArticleImages(container: ParentNode): void {
  container.querySelectorAll<HTMLImageElement>('img').forEach(img => {
    const src = img.getAttribute('src')?.trim();
    if (src && /^https?:\/\//i.test(src)) {
      img.setAttribute('src', normalizeImageUrl(src));
    }
    img.setAttribute('referrerpolicy', 'no-referrer');
  });

  container.querySelectorAll<HTMLElement>('img[srcset], source[srcset]').forEach(element => {
    const srcset = element.getAttribute('srcset');
    if (srcset) element.setAttribute('srcset', resolveSrcset(srcset));
  });

  container.querySelectorAll<HTMLVideoElement>('video[poster]').forEach(video => {
    const poster = video.getAttribute('poster')?.trim();
    if (poster && /^https?:\/\//i.test(poster)) {
      video.setAttribute('poster', normalizeImageUrl(poster));
    }
  });
}
