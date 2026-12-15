import type {
  AttentionAnalysisData,
  BodyTranslationData,
  DigestItem,
} from '@/types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateTitleTranslations(
  value: unknown,
  articleIds: Set<string>
): Array<{ articleId: string; translatedTitle: string }> {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap(item => {
    if (!isRecord(item)) return [];
    const articleId = item.articleId;
    const translatedTitle = item.translatedTitle;
    if (
      typeof articleId !== 'string' ||
      typeof translatedTitle !== 'string' ||
      !translatedTitle.trim() ||
      !articleIds.has(articleId) ||
      seen.has(articleId)
    ) return [];
    seen.add(articleId);
    return [{ articleId, translatedTitle: translatedTitle.trim() }];
  });
}

export function validateBodyTranslation(
  value: unknown,
  validBlockIds: Set<string>
): BodyTranslationData['blocks'] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap(item => {
    if (!isRecord(item)) return [];
    const blockId = item.blockId;
    const translatedText = item.translatedText;
    if (
      typeof blockId !== 'string' ||
      typeof translatedText !== 'string' ||
      !validBlockIds.has(blockId) ||
      seen.has(blockId)
    ) return [];
    seen.add(blockId);
    return [{ blockId, translatedText: translatedText.trim() }];
  });
}

const LEVELS = new Set(['high', 'medium', 'low']);
const CATEGORIES = new Set(['conclusion', 'evidence', 'action']);

export function validateAttentionAnalysis(
  value: unknown,
  blockTextMap: Map<string, string>
): AttentionAnalysisData {
  if (!isRecord(value)) throw new Error('AI 阅读分析格式无效');
  const highlights = Array.isArray(value.highlights)
    ? value.highlights.slice(0, 8).flatMap((item, index) => {
        if (!isRecord(item)) return [];
        const blockId = item.blockId;
        const quote = item.quote;
        const importance = item.importance;
        const category = item.category;
        const explanation = item.explanation;
        const blockText = typeof blockId === 'string' ? blockTextMap.get(blockId) : undefined;
        if (
          typeof blockId !== 'string' ||
          !blockText ||
          typeof quote !== 'string' ||
          !quote.trim() ||
          !blockText.includes(quote.trim()) ||
          typeof importance !== 'string' ||
          !LEVELS.has(importance) ||
          typeof category !== 'string' ||
          !CATEGORIES.has(category) ||
          typeof explanation !== 'string'
        ) return [];
        return [{
          id: typeof item.id === 'string' ? item.id : `h${index + 1}`,
          blockId,
          quote: quote.trim(),
          importance: importance as 'high' | 'medium' | 'low',
          category: category as 'conclusion' | 'evidence' | 'action',
          explanation: explanation.trim(),
        }];
      })
    : [];

  const quality = isRecord(value.quality) ? value.quality : {};
  const readingGuide = isRecord(value.readingGuide) ? value.readingGuide : {};
  const validIds = new Set(blockTextMap.keys());
  const filterIds = (candidate: unknown) =>
    Array.isArray(candidate)
      ? candidate.filter((id): id is string => typeof id === 'string' && validIds.has(id))
      : [];

  return {
    overview: typeof value.overview === 'string' ? value.overview.trim() : '',
    tags: Array.isArray(value.tags)
      ? value.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 8)
      : [],
    highlights,
    quality: {
      level: typeof quality.level === 'string' && LEVELS.has(quality.level)
        ? quality.level as 'high' | 'medium' | 'low'
        : 'medium',
      evidenceDensity: typeof quality.evidenceDensity === 'string' && LEVELS.has(quality.evidenceDensity)
        ? quality.evidenceDensity as 'high' | 'medium' | 'low'
        : 'medium',
      reasons: Array.isArray(quality.reasons)
        ? quality.reasons.filter((reason): reason is string => typeof reason === 'string').slice(0, 5)
        : [],
    },
    readingGuide: {
      estimatedMinutes: typeof readingGuide.estimatedMinutes === 'number'
        ? Math.max(1, Math.min(120, Math.round(readingGuide.estimatedMinutes)))
        : 1,
      priorityBlockIds: filterIds(readingGuide.priorityBlockIds),
      skippableBlockIds: filterIds(readingGuide.skippableBlockIds),
    },
  };
}

export interface DigestCandidate {
  index: number;
  articleId: string;
  title: string;
  feedTitle: string;
  feedId: string;
  link: string;
  pubDate: number;
}

const IMPORTANCE_ORDER: Record<DigestItem['importance'], number> = {
  high: 0,
  medium: 1,
  low: 2,
};

function findMatchingCandidate(
  entry: Record<string, unknown>,
  candidates: DigestCandidate[],
  byId: Map<string, DigestCandidate>,
  byIndex: Map<number, DigestCandidate>,
  byLink: Map<string, DigestCandidate>
): DigestCandidate | undefined {
  const rawId = typeof entry.articleId === 'string' ? entry.articleId.trim() : '';
  if (rawId && byId.has(rawId)) return byId.get(rawId);

  if (typeof entry.index === 'number' && Number.isInteger(entry.index) && byIndex.has(entry.index)) {
    return byIndex.get(entry.index);
  }
  if (rawId) {
    const numMatch = /^#?(\d+)$/.exec(rawId);
    if (numMatch) {
      const parsedIdx = Number(numMatch[1]);
      if (byIndex.has(parsedIdx)) return byIndex.get(parsedIdx);
    }
  }

  const rawLink = typeof entry.link === 'string' ? entry.link.trim() : '';
  if (rawLink && byLink.has(rawLink)) return byLink.get(rawLink);

  const rawTitle = typeof entry.title === 'string' ? entry.title.trim().toLowerCase() : '';
  if (rawTitle) {
    return candidates.find(c => {
      const cTitle = c.title.trim().toLowerCase();
      return cTitle === rawTitle || (rawTitle.length >= 6 && cTitle.includes(rawTitle));
    });
  }
  return undefined;
}

export function validateDigestResponse(
  value: unknown,
  candidates: DigestCandidate[]
): { overview: string; themes: string[]; items: DigestItem[] } {
  const rawItems = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.items)
      ? value.items
      : null;
  if (!rawItems) throw new Error('每日简报格式无效');

  const overview = isRecord(value) && typeof value.overview === 'string' ? value.overview.trim() : '';
  const themes = isRecord(value) && Array.isArray(value.themes)
    ? value.themes.filter((t): t is string => typeof t === 'string' && !!t.trim()).map(t => t.trim()).slice(0, 6)
    : [];

  const byId = new Map(candidates.map(c => [c.articleId, c]));
  const byIndex = new Map(candidates.map(c => [c.index, c]));
  const byLink = new Map(candidates.filter(c => c.link).map(c => [c.link, c]));
  const seenIds = new Set<string>();
  const items: DigestItem[] = [];

  for (const raw of rawItems) {
    if (!isRecord(raw)) continue;
    const candidate = findMatchingCandidate(raw, candidates, byId, byIndex, byLink);
    if (!candidate || seenIds.has(candidate.articleId)) continue;
    seenIds.add(candidate.articleId);

    const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : candidate.title;
    const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
    const reason = typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : undefined;
    const tags = Array.isArray(raw.tags)
      ? raw.tags.filter((t): t is string => typeof t === 'string' && !!t.trim()).map(t => t.trim()).slice(0, 3)
      : undefined;
    const importance: DigestItem['importance'] =
      typeof raw.importance === 'string' && LEVELS.has(raw.importance)
        ? (raw.importance as DigestItem['importance'])
        : 'medium';

    items.push({
      articleId: candidate.articleId,
      title,
      originalTitle: candidate.title,
      summary,
      reason,
      tags: tags && tags.length > 0 ? tags : undefined,
      feedTitle: candidate.feedTitle,
      feedId: candidate.feedId,
      importance,
      link: candidate.link,
      pubDate: candidate.pubDate,
    });
  }

  if (items.length === 0) throw new Error('每日简报格式无效');
  items.sort((a, b) => IMPORTANCE_ORDER[a.importance] - IMPORTANCE_ORDER[b.importance]);
  return { overview, themes, items };
}
