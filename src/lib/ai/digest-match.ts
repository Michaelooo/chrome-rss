import type { Article, DigestItem } from '@/types';

const LATIN_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'into',
  'over',
  'more',
  'new',
  'http',
  'https',
  'www',
  'com',
  'rss',
  'api',
  'app',
  'web',
]);

const CJK_STOP_BIGRAMS = new Set([
  '文章',
  '内容',
  '发布',
  '推出',
  '宣布',
  '表示',
  '研究',
  '探索',
  '服务',
  '功能',
  '系统',
  '技术',
  '平台',
  '用户',
  '支持',
  '使用',
  '提升',
  '进行',
  '通过',
  '基于',
  '相关',
  '以及',
  '成为',
  '提供',
  '实现',
]);

function normalizeLink(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    const host = url.host.toLowerCase();
    const path = `${url.pathname}${url.search}`.replace(/\/+$/, '');
    return `${host}${path}`;
  } catch {
    return trimmed
      .replace(/^https?:\/\//i, '')
      .replace(/#.*$/, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  }
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractLatinTokens(text: string): string[] {
  const seen = new Set<string>();
  const parts = text.toLowerCase().split(/[^a-z0-9]+/);
  for (const part of parts) {
    if (part.length < 2 || LATIN_STOPWORDS.has(part)) continue;
    seen.add(part);
  }
  return Array.from(seen);
}

function extractCjkBigrams(text: string): string[] {
  const seen = new Set<string>();
  const sequences = text.match(/[\u4e00-\u9fff]+/g) || [];
  for (const seq of sequences) {
    if (seq.length < 2) continue;
    for (let i = 0; i <= seq.length - 2; i += 1) {
      const bigram = seq.slice(i, i + 2);
      if (!CJK_STOP_BIGRAMS.has(bigram)) {
        seen.add(bigram);
      }
    }
  }
  return Array.from(seen);
}

export function matchDigestItemToArticle(
  item: DigestItem,
  recentArticles: Article[],
  feedTitleById: Map<string, string>,
  excludedIds?: Set<string>
): Article | undefined {
  const eligible = excludedIds?.size
    ? recentArticles.filter(article => !excludedIds.has(article.id))
    : recentArticles;
  if (eligible.length === 0) return undefined;

  // 1. Exact articleId match
  if (item.articleId) {
    const byId = eligible.find(article => article.id === item.articleId);
    if (byId) return byId;
  }

  // 2. Normalized link match
  const normItemLink = normalizeLink(item.link);
  if (normItemLink) {
    const byLink = eligible.find(article => normalizeLink(article.link) === normItemLink);
    if (byLink) return byLink;
  }

  // 3. Exact or substring title / originalTitle match
  const titleCandidates = [item.originalTitle, item.title]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim().toLowerCase());

  if (titleCandidates.length > 0) {
    const byTitle = eligible.find(article => {
      const articleTitle = article.title.trim().toLowerCase();
      if (!articleTitle) return false;
      return titleCandidates.some(
        candidate =>
          articleTitle === candidate ||
          (candidate.length >= 6 &&
            (articleTitle.includes(candidate) || candidate.includes(articleTitle)))
      );
    });
    if (byTitle) return byTitle;
  }

  // 4. Weighted Latin token + CJK bigram scoring with feed affinity boost
  const queryText = [item.originalTitle, item.title, item.summary].filter(Boolean).join(' ');
  const latinTokens = extractLatinTokens(queryText);
  const cjkBigrams = extractCjkBigrams(queryText);
  if (latinTokens.length === 0 && cjkBigrams.length === 0) return undefined;

  const normFeedTitle = item.feedTitle?.trim().toLowerCase() || '';

  let bestArticle: Article | undefined;
  let bestScore = 0;

  for (const article of eligible) {
    const titleLower = article.title.toLowerCase();
    const bodyText =
      article.summary?.text || stripTags(article.description || article.content || '').slice(0, 600);
    const bodyLower = bodyText.toLowerCase();

    let score = 0;
    let distinctHits = 0;

    for (const token of latinTokens) {
      if (titleLower.includes(token)) {
        score += 4;
        distinctHits += 1;
      } else if (bodyLower.includes(token)) {
        score += 2;
        distinctHits += 1;
      }
    }

    for (const bigram of cjkBigrams) {
      if (titleLower.includes(bigram)) {
        score += 1.5;
        distinctHits += 1;
      } else if (bodyLower.includes(bigram)) {
        score += 0.5;
        distinctHits += 1;
      }
    }

    if (distinctHits === 0) continue;

    const candidateFeedTitle = (feedTitleById.get(article.feedId) || '').trim().toLowerCase();
    const sameFeed = Boolean(
      (item.feedId && article.feedId === item.feedId) ||
        (normFeedTitle &&
          candidateFeedTitle &&
          (candidateFeedTitle === normFeedTitle ||
            (normFeedTitle.length >= 2 &&
              (candidateFeedTitle.includes(normFeedTitle) ||
                normFeedTitle.includes(candidateFeedTitle)))))
    );

    if (sameFeed) {
      score *= 1.8;
    }

    const accepted = score >= 4 || (sameFeed && score >= 3 && distinctHits >= 2);
    if (accepted && score > bestScore) {
      bestScore = score;
      bestArticle = article;
    }
  }

  return bestArticle;
}
