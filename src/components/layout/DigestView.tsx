import React, { useEffect, useState } from 'react';
import { Newspaper, RefreshCw, ExternalLink } from 'lucide-react';
import { ScrollArea } from '@/components/ui/ScrollArea';
import { Button } from '@/components/ui/Button';
import { useAppStore } from '@/store';
import { getDigestByDate, db } from '@/lib/storage/db';
import { generateDigest } from '@/lib/ai';
import { cn, getLocalDateString } from '@/lib/utils';
import type { Digest, TitleTranslationData } from '@/types';

export const DigestView: React.FC = () => {
  const { setUIState } = useAppStore();
  const [digest, setDigest] = useState<Digest | undefined>();
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [articlePresentation, setArticlePresentation] = useState<Record<string, { title?: string }>>({});

  // Local calendar date (fixes UTC timezone drift in GMT+8 morning hours)
  const today = getLocalDateString();

  useEffect(() => {
    void loadDigest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [today]);

  const loadArticlePresentation = async (articleIds: string[]) => {
    if (articleIds.length === 0) {
      setArticlePresentation({});
      return;
    }
    const artifacts = await db.articleArtifacts
      .where('articleId')
      .anyOf(articleIds)
      .toArray();
    const presentation: Record<string, { title?: string }> = {};
    artifacts.forEach(artifact => {
      if (artifact.status !== 'completed') return;
      const current = presentation[artifact.articleId] || {};
      if (artifact.kind === 'title-translation') {
        current.title = (artifact.data as TitleTranslationData | undefined)?.translatedTitle;
      }
      presentation[artifact.articleId] = current;
    });
    setArticlePresentation(presentation);
  };

  const loadDigest = async () => {
    setLoading(true);
    try {
      const d = await getDigestByDate(today);
      setDigest(d);
      await loadArticlePresentation(d?.items.map(item => item.articleId) || []);
    } catch (err) {
      console.error('Failed to load digest:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleRefresh = async () => {
    setGenerating(true);
    setError(null);
    try {
      const d = await generateDigest();
      setDigest(d);
      await loadArticlePresentation(d.items.map(item => item.articleId));
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成简报失败');
    } finally {
      setGenerating(false);
    }
  };

  const handleArticleClick = (articleId: string) => {
    setUIState({
      specialView: undefined,
      selectedArticleId: articleId,
      filterBy: 'all',
    });
  };

  return (
    <div className="h-full flex flex-col bg-surface-paper">
      <header className="px-6 py-4 border-b border-hairline flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Newspaper className="h-5 w-5 text-editorial-accent" />
          <div>
            <h2 className="font-editorial-serif text-xl font-semibold text-ink-primary leading-tight">
              今日简报
            </h2>
            <p className="tabular-nums text-xs text-ink-muted mt-0.5">
              {today}
              {digest ? ` · 生成于 ${new Date(digest.generatedAt).toLocaleTimeString()}` : ''}
            </p>
          </div>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => void handleRefresh()}
          disabled={generating}
          className="gap-1.5"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', generating && 'animate-spin')} />
          {generating ? '生成中...' : '刷新简报'}
        </Button>
      </header>

      <ScrollArea className="flex-1">
        <div className="px-6 py-8 space-y-4 max-w-3xl mx-auto">
          {error && (
            <div className="rounded-xl border border-red-300/60 bg-red-50/70 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
              {error}
            </div>
          )}

          {loading ? (
            <div className="space-y-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="rounded-xl border border-hairline bg-surface-elevated p-5 space-y-2.5">
                  <div className="h-4 w-2/3 rounded skeleton-shimmer" />
                  <div className="h-3.5 w-full rounded skeleton-shimmer" />
                  <div className="h-3 w-32 rounded skeleton-shimmer" />
                </div>
              ))}
            </div>
          ) : digest?.items.length ? (
            digest.items.map(item => (
              <article
                key={item.articleId}
                className="rounded-xl border border-hairline bg-surface-elevated p-5 transition-colors hover:border-hairline-strong"
              >
                <div className="flex items-start gap-3">
                  <span
                    className={cn(
                      'mt-0.5 rounded-full px-2 py-0.5 text-[11px] font-medium flex-shrink-0',
                      item.importance === 'high'
                        ? 'bg-editorial-accent-soft text-editorial-accent'
                        : item.importance === 'medium'
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          : 'bg-surface-rail text-ink-muted'
                    )}
                  >
                    {item.importance === 'high' ? '重要' : item.importance === 'medium' ? '推荐' : '一般'}
                  </span>
                  <div className="flex-1 min-w-0">
                    <button
                      type="button"
                      onClick={() => handleArticleClick(item.articleId)}
                      className="text-left w-full"
                    >
                      <h3 className="font-editorial-serif text-lg font-semibold text-ink-primary hover:text-editorial-accent transition-colors leading-snug">
                        {articlePresentation[item.articleId]?.title || item.title}
                      </h3>
                    </button>
                    <p className="text-sm text-ink-secondary mt-2 leading-relaxed">{item.summary}</p>
                    <div className="flex items-center gap-3 mt-3 text-xs text-ink-muted">
                      <span className="font-medium text-ink-secondary">{item.feedTitle}</span>
                      {item.link && (
                        <a
                          href={item.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-editorial-accent hover:underline"
                          onClick={e => e.stopPropagation()}
                        >
                          查看原文
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            ))
          ) : (
            !error && (
              <div className="text-center py-16 text-ink-muted">
                <p className="font-editorial-serif text-lg text-ink-primary">暂无今日简报</p>
                <p className="text-xs mt-1.5">点击右上角“刷新简报”，由 AI 提炼过去 24 小时的重要文章</p>
              </div>
            )
          )}
        </div>
      </ScrollArea>
    </div>
  );
};
