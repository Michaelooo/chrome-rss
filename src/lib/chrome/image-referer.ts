export type ImageRefererMode = 'set' | 'clear';

export interface ImageRefererRuleRequest {
  type: 'ENABLE_IMAGE_REFERER';
  payload: {
    imageUrl: string;
    articleUrl?: string;
    mode?: ImageRefererMode;
  };
}

const UNSAFE_REFERER_ARTICLE_HOSTS = [
  'weixin.sogou.com',
  'plink.anyfeeder.com',
  'wechat2rss.bestblogs.dev',
  'feeds.feedburner.com',
  'feedproxy.google.com',
  'news.google.com',
];

const NO_EXTERNAL_REFERER_IMAGE_HOST_PATTERNS = [
  /(?:^|\.)(?:qpic|qlogo)\.cn$/i,
  /(?:^|\.)jintiankansha\.me$/i,
  /(?:^|\.)wechat2rss\.bestblogs\.dev$/i,
];

const verifiedRefererOrigins = new Set<string>();

function getOrigin(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

export function markImageRefererOriginVerified(imageUrl: string): void {
  const origin = getOrigin(imageUrl);
  if (origin) verifiedRefererOrigins.add(origin);
}

export function isImageRefererOriginVerified(imageUrl: string): boolean {
  const origin = getOrigin(imageUrl);
  return origin ? verifiedRefererOrigins.has(origin) : false;
}

export function resetVerifiedRefererOrigins(): void {
  verifiedRefererOrigins.clear();
}

function isHostMatch(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

export function shouldUseArticleUrlAsReferer(imageUrl: string, articleUrl?: string): boolean {
  if (!imageUrl || !articleUrl) return false;
  let image: URL;
  let article: URL;
  try {
    image = new URL(imageUrl);
    article = new URL(articleUrl);
  } catch {
    return false;
  }

  if (
    (image.protocol !== 'http:' && image.protocol !== 'https:') ||
    (article.protocol !== 'http:' && article.protocol !== 'https:')
  ) {
    return false;
  }

  if (UNSAFE_REFERER_ARTICLE_HOSTS.some(domain => isHostMatch(article.hostname, domain))) {
    return false;
  }

  if (NO_EXTERNAL_REFERER_IMAGE_HOST_PATTERNS.some(pattern => pattern.test(image.hostname))) {
    return false;
  }

  return true;
}

export async function enableImageReferer(imageUrl: string, articleUrl: string): Promise<void> {
  if (!chrome.runtime?.sendMessage) {
    throw new Error('当前环境无法设置图片来源');
  }
  const response = await chrome.runtime.sendMessage({
    type: 'ENABLE_IMAGE_REFERER',
    payload: { imageUrl, articleUrl, mode: 'set' },
  } satisfies ImageRefererRuleRequest);
  if (!response?.success) {
    throw new Error(response?.error || '设置图片来源失败');
  }
}

export async function clearImageReferer(imageUrl: string): Promise<void> {
  if (!chrome.runtime?.sendMessage) {
    return;
  }
  const response = await chrome.runtime.sendMessage({
    type: 'ENABLE_IMAGE_REFERER',
    payload: { imageUrl, mode: 'clear' },
  } satisfies ImageRefererRuleRequest);
  if (!response?.success) {
    throw new Error(response?.error || '清理图片来源规则失败');
  }
}
