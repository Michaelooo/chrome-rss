// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { validateAttentionAnalysis, validateBodyTranslation, validateDigestResponse, validateTitleTranslations } from './validation';

describe('AI response validation', () => {
  it('maps translated titles by article id and drops invalid duplicates', () => {
    const result = validateTitleTranslations([
      { articleId: 'a2', translatedTitle: '标题二' },
      { articleId: 'a1', translatedTitle: '标题一' },
      { articleId: 'a1', translatedTitle: '重复' },
      { articleId: 'unknown', translatedTitle: '未知' },
    ], new Set(['a1', 'a2']));
    expect(result).toEqual([
      { articleId: 'a2', translatedTitle: '标题二' },
      { articleId: 'a1', translatedTitle: '标题一' },
    ]);
  });

  it('drops body translation blocks that were not requested', () => {
    expect(validateBodyTranslation([
      { blockId: 'b1', translatedText: '一' },
      { blockId: 'b3', translatedText: '三' },
    ], new Set(['b1', 'b2']))).toEqual([
      { blockId: 'b1', translatedText: '一' },
    ]);
  });

  it('only keeps highlights with exact quotes in existing blocks', () => {
    const data = validateAttentionAnalysis({
      overview: 'overview',
      tags: ['tag'],
      highlights: [
        { id: 'h1', blockId: 'b1', quote: 'exact quote', importance: 'high', category: 'evidence', explanation: 'reason' },
        { id: 'h2', blockId: 'b1', quote: 'invented', importance: 'high', category: 'evidence', explanation: 'reason' },
      ],
      quality: { level: 'high', evidenceDensity: 'medium', reasons: ['data'] },
      readingGuide: { estimatedMinutes: 5, priorityBlockIds: ['b1', 'bad'], skippableBlockIds: [] },
    }, new Map([['b1', 'contains exact quote here']]));

    expect(data.highlights).toHaveLength(1);
    expect(data.readingGuide.priorityBlockIds).toEqual(['b1']);
  });

  it('grounds digest items to real candidates via articleId or index and strips hallucinated fields', () => {
    const candidates = [
      {
        index: 1,
        articleId: 'real-a1',
        title: 'Original One',
        feedTitle: 'Feed A',
        feedId: 'feed-a',
        link: 'https://example.com/1',
        pubDate: 1000,
      },
      {
        index: 2,
        articleId: 'real-a2',
        title: 'Original Two',
        feedTitle: 'Feed B',
        feedId: 'feed-b',
        link: 'https://example.com/2',
        pubDate: 2000,
      },
    ];

    const result = validateDigestResponse(
      {
        overview: '今日重点聚焦架构演进。',
        themes: ['架构', 'AI'],
        items: [
          {
            articleId: '2', // index fallback inside articleId
            title: '次要条目',
            summary: '摘要二',
            reason: '值得关注',
            tags: ['AI', '工程'],
            importance: 'low',
            feedId: 'hallucinated-feed',
            link: 'https://evil.test/fake',
          },
          {
            articleId: 'real-a1',
            index: 1,
            title: '核心条目',
            summary: '摘要一',
            importance: 'high',
          },
          {
            articleId: 'unknown-id',
            title: '不存在的条目',
            summary: '应被过滤',
            importance: 'high',
          },
        ],
      },
      candidates
    );

    expect(result.overview).toBe('今日重点聚焦架构演进。');
    expect(result.themes).toEqual(['架构', 'AI']);
    expect(result.items).toHaveLength(2);
    // Sorted high -> low
    expect(result.items[0].articleId).toBe('real-a1');
    expect(result.items[0].importance).toBe('high');
    // Second item grounded to real-a2 with authoritative link/feedId
    expect(result.items[1].articleId).toBe('real-a2');
    expect(result.items[1].link).toBe('https://example.com/2');
    expect(result.items[1].feedId).toBe('feed-b');
    expect(result.items[1].tags).toEqual(['AI', '工程']);
  });
});
