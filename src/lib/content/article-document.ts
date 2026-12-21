import type {
  Article,
  ArticleBlockType,
  ArticleContentSource,
  ArticleDocument,
  ArticleDocumentBlock,
} from '@/types';
import { db, saveArticleDocument } from '@/lib/storage/db';
import { LruCache } from '@/lib/utils';
import { normalizeArticleImages, recoverLazyMedia, removeTrackingPixels, resolveArticleUrls, stripVisuallyHiddenElements } from './media';
import { sanitizeArticleHtml } from './sanitize';

export const ARTICLE_DOCUMENT_PIPELINE_VERSION = 5;

const ENTITY_TAG_PATTERN = /&lt;\s*(\/?\s*(?:img|br|hr|source|video|audio|picture|figure|figcaption|p|div|span|a|table|tbody|thead|tfoot|tr|td|th|ul|ol|li|h[1-6]|blockquote|pre|code|em|strong|b|i|u|s|del|ins|mark|sub|sup|iframe)\b)([^]*?)&gt;/gi;
const BLOCK_SELECTOR = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,figcaption,td,th';

const documentCache = new LruCache<string, ArticleDocument>(24);

export function computeRawSignature(source: ArticleContentSource, html: string): string {
  const len = html.length;
  const head = html.slice(0, 64);
  const tail = len > 64 ? html.slice(-64) : '';
  return `${source}:${len}:${head}:${tail}`;
}

export function invalidateArticleDocumentCache(articleId: string): void {
  documentCache.delete(articleId);
}

export function getCachedArticleDocument(article: Article): ArticleDocument | null {
  const selected = selectArticleContent(article);
  if (!selected) return null;
  const cached = documentCache.get(article.id);
  if (!cached) return null;
  const signature = computeRawSignature(selected.source, selected.html);
  if (
    cached.pipelineVersion === ARTICLE_DOCUMENT_PIPELINE_VERSION &&
    cached.source === selected.source &&
    cached.rawSignature === signature
  ) {
    return cached;
  }
  return null;
}

export function selectArticleContent(article: Article): {
  source: ArticleContentSource;
  html: string;
} | null {
  const candidates: Array<[ArticleContentSource, string | undefined]> = [
    ['fullContent', article.fullContent],
    ['content', article.content],
    ['description', article.description],
  ];

  for (const [source, html] of candidates) {
    if (html?.trim()) return { source, html };
  }
  return null;
}

function normalizeText(value: string): string {
  return value.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

function blockTypeFor(element: Element): ArticleBlockType {
  const tag = element.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if (tag === 'li') return 'list-item';
  if (tag === 'blockquote') return 'blockquote';
  if (tag === 'pre') return 'code';
  if (tag === 'figcaption') return 'caption';
  if (tag === 'td' || tag === 'th') return 'table-cell';
  return 'paragraph';
}

export async function hashText(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function assignBlocks(container: HTMLElement): Promise<ArticleDocumentBlock[]> {
  let elements = Array.from(container.querySelectorAll<HTMLElement>(BLOCK_SELECTOR));
  if (elements.length === 0) {
    elements = Array.from(container.children).filter(
      (element): element is HTMLElement => element instanceof HTMLElement && !!normalizeText(element.textContent || '')
    );
  }

  const entries: Array<{ element: HTMLElement; type: ArticleBlockType; text: string }> = [];
  for (const element of elements) {
    const text = normalizeText(element.textContent || '');
    if (!text) continue;
    entries.push({ element, type: blockTypeFor(element), text });
  }

  // Parallel SHA-256 across all blocks instead of sequential awaits
  const hashes = await Promise.all(
    entries.map(entry => hashText(`${entry.type}\n${entry.text}`).then(h => h.slice(0, 12)))
  );

  const occurrences = new Map<string, number>();
  const blocks: ArticleDocumentBlock[] = [];

  for (let i = 0; i < entries.length; i += 1) {
    const { element, type, text } = entries[i];
    const textHash = hashes[i];
    const occurrence = (occurrences.get(textHash) || 0) + 1;
    occurrences.set(textHash, occurrence);
    const id = `b-${textHash}-${occurrence}`;
    element.setAttribute('data-block-id', id);
    blocks.push({ id, type, text, html: element.innerHTML, order: blocks.length });
  }

  return blocks;
}

function calculateCompleteness(
  source: ArticleContentSource,
  textLength: number,
  imageCount: number,
  restoredImageCount: number
): ArticleDocument['completeness'] {
  const reasons: string[] = [];
  if (source === 'description') reasons.push('当前仅获取到文章摘要');
  if (textLength < 500) reasons.push('正文内容较短，可能不完整');
  if (restoredImageCount > 0) reasons.push(`已恢复 ${restoredImageCount} 个懒加载图片资源`);

  const level = source === 'description' || textLength < 500
    ? 'low'
    : source === 'content' || textLength < 1500
      ? 'medium'
      : 'high';

  return { level, reasons, imageCount, restoredImageCount };
}

export function buildTranslatedDocumentHtml(
  document: ArticleDocument,
  translations: Map<string, string>,
  mode: 'translated' | 'bilingual'
): string {
  const container = window.document.createElement('div');
  container.innerHTML = document.canonicalHtml;

  container.querySelectorAll<HTMLElement>('[data-block-id]').forEach(block => {
    const blockId = block.dataset.blockId;
    const translatedText = blockId ? translations.get(blockId) : undefined;
    if (!translatedText) return;

    if (mode === 'translated') {
      const media = Array.from(block.querySelectorAll(':scope > img, :scope > picture, :scope > video, :scope > figure'))
        .map(element => element.cloneNode(true));
      block.replaceChildren(...media, window.document.createTextNode(translatedText));
      block.classList.add('article-translation-block');
      return;
    }

    const translation = window.document.createElement(block.matches('li') ? 'li' : 'div');
    translation.className = 'article-translation-block';
    translation.textContent = translatedText;
    if (block.matches('li')) {
      translation.classList.add('article-translation-list-item');
      block.insertAdjacentElement('afterend', translation);
    } else if (block.matches('td, th')) {
      block.appendChild(translation);
    } else {
      block.insertAdjacentElement('afterend', translation);
    }
  });

  return container.innerHTML;
}

function findFirstMeaningfulElement(root: Element): Element | null {
  let current: Element | null = root;
  // Drill down at most 3 single-wrapper levels (e.g. Readability's #readability-page-1 > div)
  for (let depth = 0; depth < 3 && current; depth += 1) {
    const firstChild: Element | undefined = Array.from(current.children).find(
      child => normalizeText(child.textContent || '') !== '' || child.querySelector('img, video, iframe, table, pre') !== null
    );
    if (!firstChild) return null;
    if (firstChild.tagName === 'H1') return firstChild;
    if (firstChild.tagName === 'DIV' && current.children.length === 1) {
      current = firstChild;
      continue;
    }
    return firstChild;
  }
  return null;
}

function normalizeArticleDom(container: HTMLElement, articleTitle: string): void {
  // 1. Strip duplicate leading title heading matching article.title
  const normalizedTitle = normalizeText(articleTitle).toLowerCase();
  if (normalizedTitle) {
    const firstEl = findFirstMeaningfulElement(container);
    if (
      firstEl &&
      firstEl.tagName === 'H1' &&
      normalizeText(firstEl.textContent || '').toLowerCase() === normalizedTitle
    ) {
      firstEl.remove();
    }
  }

  // 2. Remove empty spacer paragraphs
  container.querySelectorAll('p').forEach(p => {
    if (
      normalizeText(p.textContent || '') === '' &&
      p.querySelector('img, picture, video, audio, iframe, hr, table, pre, code') === null
    ) {
      p.remove();
    }
  });

  // 3. Collapse runs of 3+ consecutive <br> nodes down to at most 2
  container.querySelectorAll('p, div, section, article, blockquote, li').forEach(parent => {
    let brRun = 0;
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE && !(node.textContent || '').trim()) {
        continue;
      }
      if (node instanceof HTMLElement && node.tagName === 'BR') {
        brRun += 1;
        if (brRun > 2) {
          node.remove();
        }
      } else {
        brRun = 0;
      }
    }
  });

  // 4. Wrap top-level tables in an accessible horizontal scroll region
  container.querySelectorAll('table').forEach(table => {
    if (table.closest('.article-table-wrapper')) return;
    if (table.parentElement?.closest('table')) return;
    const wrapper = container.ownerDocument.createElement('div');
    wrapper.className = 'article-table-wrapper';
    wrapper.setAttribute('tabindex', '0');
    wrapper.setAttribute('role', 'region');
    wrapper.setAttribute('aria-label', 'Data table');
    table.parentNode?.insertBefore(wrapper, table);
    wrapper.appendChild(table);
  });
}

export async function buildArticleDocument(article: Article): Promise<ArticleDocument | null> {
  const selected = selectArticleContent(article);
  if (!selected) return null;

  const container = document.createElement('div');
  container.innerHTML = selected.html.replace(ENTITY_TAG_PATTERN, '<$1$2>');
  stripVisuallyHiddenElements(container);
  removeTrackingPixels(container);
  const mediaStats = recoverLazyMedia(container);
  if (article.link) resolveArticleUrls(container, article.link);
  normalizeArticleImages(container);
  container.innerHTML = sanitizeArticleHtml(container.innerHTML);
  normalizeArticleDom(container, article.title);

  const blocks = await assignBlocks(container);
  const normalizedText = blocks.map(block => `${block.type}\n${block.text}`).join('\n\n');
  const contentHash = await hashText(
    `${ARTICLE_DOCUMENT_PIPELINE_VERSION}\n${selected.source}\n${normalizedText}`
  );
  const now = Date.now();
  const textLength = blocks.reduce((total, block) => total + block.text.length, 0);

  return {
    articleId: article.id,
    source: selected.source,
    canonicalHtml: container.innerHTML,
    blocks,
    contentHash,
    pipelineVersion: ARTICLE_DOCUMENT_PIPELINE_VERSION,
    textLength,
    rawLength: selected.html.length,
    rawSignature: computeRawSignature(selected.source, selected.html),
    completeness: calculateCompleteness(
      selected.source,
      textLength,
      mediaStats.imageCount,
      mediaStats.restoredImageCount
    ),
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Returns a cached ArticleDocument (memory LRU -> IndexedDB -> fresh build).
 * Avoids repeating DOMPurify and SHA-256 hashing when reopening articles.
 */
export async function getOrBuildArticleDocument(
  article: Article,
  forceRebuild = false
): Promise<ArticleDocument | null> {
  const selected = selectArticleContent(article);
  if (!selected) return null;

  const signature = computeRawSignature(selected.source, selected.html);
  if (!forceRebuild) {
    const memoryHit = documentCache.get(article.id);
    if (
      memoryHit &&
      memoryHit.pipelineVersion === ARTICLE_DOCUMENT_PIPELINE_VERSION &&
      memoryHit.source === selected.source &&
      memoryHit.rawSignature === signature
    ) {
      return memoryHit;
    }

    const stored = await db.articleDocuments.get(article.id);
    if (
      stored &&
      stored.pipelineVersion === ARTICLE_DOCUMENT_PIPELINE_VERSION &&
      stored.source === selected.source &&
      stored.rawSignature === signature
    ) {
      documentCache.set(article.id, stored);
      return stored;
    }
  }

  const built = await buildArticleDocument(article);
  if (built) {
    documentCache.set(article.id, built);
    await saveArticleDocument(built);
  }
  return built;
}

export async function prefetchArticleDocument(articleId: string): Promise<void> {
  if (documentCache.has(articleId)) return;
  try {
    const article = await db.articles.get(articleId);
    if (!article) return;
    await getOrBuildArticleDocument(article);
  } catch {
    // Prefetch is best-effort
  }
}
