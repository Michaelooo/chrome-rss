import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ExternalLink,
  Star,
  FileText,
  Languages,
  Sparkles,
  ListTree,
  Maximize2,
  Minimize2,
  Mail,
  MailOpen,
  ChevronLeft,
  ChevronRight,
  BookOpen,
  RefreshCw,
  ArrowUp,
  Undo2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ScrollArea } from '@/components/ui/ScrollArea';
import { Button } from '@/components/ui/Button';
import { FeedIcon } from '@/components/ui/FeedIcon';
import { useAppStore } from '@/store';
import type {
  Article,
  ArticleArtifact,
  ArticleDocument,
  AttentionAnalysisData,
  BodyTranslationData,
  Settings,
  TitleTranslationData,
} from '@/types';
import {
  db,
  getArticleArtifacts,
  markArticleAsRead as persistReadStatus,
} from '@/lib/storage/db';
import { updateUnreadBadge } from '@/lib/chrome/badge';
import {
  clearImageReferer,
  enableImageReferer,
  isImageRefererOriginVerified,
  markImageRefererOriginVerified,
  shouldUseArticleUrlAsReferer,
} from '@/lib/chrome/image-referer';
import {
  fetchFullContent,
  isAutoFullContentBlockedUrl,
  isHelloGitHubPeriodicalUrl,
  shouldAcceptAutoFullContent,
} from '@/lib/fetcher/full-content-fetcher';
import { cn, estimateReadingMinutes, formatRelativeTime, isMostlyCjk, normalizeImageUrl } from '@/lib/utils';
import { emitArticleUpdated, subscribeArticleUpdated } from '@/lib/events/articles';
import { translateArticleWithGoogle } from '@/lib/translation';
import {
  buildTranslatedDocumentHtml,
  getCachedArticleDocument,
  getOrBuildArticleDocument,
  hashText,
  invalidateArticleDocumentCache,
} from '@/lib/content/article-document';
import { getConfiguredAIProviders, isArtifactFromConfiguredProvider } from '@/lib/ai/client';
import { summarizeArticle, translateArticleBodyWithAI } from '@/lib/ai';
import { dispatchAppCommand, subscribeAppCommand } from '@/lib/keyboard';
import { ReaderAppearancePopover, resolveFontFamilyClass } from './ReaderAppearancePopover';
import { ArticleToc, type TocHeading } from './ArticleToc';
import { ImageLightbox, type LightboxImage } from './ImageLightbox';

const FONT_SIZE_CLASS: Record<Settings['fontSize'], string> = {
  small: 'text-[14.5px]',
  medium: 'text-[16.5px]',
  large: 'text-[18.5px]',
  xlarge: 'text-[20.5px]',
};

const CONTENT_WIDTH_CLASS: Record<Settings['contentWidth'], string> = {
  narrow: 'max-w-[58ch]',
  standard: 'max-w-[68ch]',
  wide: 'max-w-[84ch]',
  xwide: 'max-w-5xl',
};

interface CodeBlockCleanupRecord {
  wrapper: HTMLDivElement;
  pre: HTMLPreElement;
  originalParent: ParentNode | null;
  nextSibling: ChildNode | null;
  copyButton: HTMLButtonElement;
  handleCopy: (event: MouseEvent) => void;
  clearTimer: () => void;
}

const enhanceCodeBlocks = (
  container: HTMLElement,
  strings: { copy: string; copied: string; failed: string } = {
    copy: 'Copy',
    copied: 'Copied',
    failed: 'Failed',
  }
): (() => void) => {
  const records: CodeBlockCleanupRecord[] = [];
  const codeBlocks = Array.from(container.querySelectorAll<HTMLPreElement>('pre'));

  codeBlocks.forEach(pre => {
    const originalParent = pre.parentNode;
    if (!originalParent) return;
    if (
      originalParent instanceof HTMLDivElement &&
      originalParent.classList.contains('article-code-container')
    ) {
      return;
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'article-code-container';

    const toolbar = document.createElement('div');
    toolbar.className = 'article-code-toolbar';

    const languageLabel = (() => {
      const codeElement = pre.querySelector('code');
      const classSource = `${codeElement?.className ?? ''} ${pre.className ?? ''}`;
      const languageMatch = classSource.match(/(?:language|lang)-([\w+-]+)/i);
      const dataLang =
        codeElement?.getAttribute('data-lang') ||
        pre.getAttribute('data-lang') ||
        pre.getAttribute('data-language');
      const rawLang = languageMatch?.[1] || dataLang;
      return rawLang ? rawLang.toUpperCase() : 'CODE';
    })();

    const badge = document.createElement('span');
    badge.className = 'article-code-badge';
    badge.textContent = languageLabel;

    const copyButton = document.createElement('button');
    copyButton.type = 'button';
    copyButton.className = 'article-code-copy';
    copyButton.textContent = strings.copy;

    let resetTimer: number | null = null;
    const clearTimer = () => {
      if (resetTimer !== null) {
        window.clearTimeout(resetTimer);
        resetTimer = null;
      }
    };

    const handleCopy = async (event: MouseEvent) => {
      event.preventDefault();
      clearTimer();

      const codeElement = pre.querySelector('code');
      const rawText = codeElement?.textContent ?? pre.textContent ?? '';

      const setStatus = (label: string) => {
        copyButton.textContent = label;
        clearTimer();
        resetTimer = window.setTimeout(() => {
          copyButton.textContent = strings.copy;
          resetTimer = null;
        }, 2000);
      };

      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(rawText);
        } else {
          const textarea = document.createElement('textarea');
          textarea.value = rawText;
          textarea.setAttribute('readonly', 'true');
          textarea.style.position = 'absolute';
          textarea.style.left = '-9999px';
          document.body.appendChild(textarea);
          textarea.select();
          document.execCommand('copy');
          document.body.removeChild(textarea);
        }
        setStatus(strings.copied);
      } catch (error) {
        console.error('Failed to copy code:', error);
        setStatus(strings.failed);
      }
    };

    copyButton.addEventListener('click', handleCopy);

    const nextSibling = pre.nextSibling;
    originalParent.insertBefore(wrapper, pre);
    wrapper.appendChild(toolbar);
    toolbar.appendChild(badge);
    toolbar.appendChild(copyButton);
    wrapper.appendChild(pre);
    pre.classList.add('article-code-block');

    records.push({
      wrapper,
      pre,
      originalParent,
      nextSibling,
      copyButton,
      handleCopy,
      clearTimer,
    });
  });

  return () => {
    records.forEach(
      ({ wrapper, pre, originalParent, nextSibling, copyButton, handleCopy, clearTimer }) => {
        clearTimer();
        copyButton.removeEventListener('click', handleCopy);
        pre.classList.remove('article-code-block');

        if (pre.parentElement === wrapper) {
          wrapper.removeChild(pre);
        }

        if (originalParent) {
          if (nextSibling && nextSibling.parentNode === originalParent) {
            originalParent.insertBefore(pre, nextSibling);
          } else {
            originalParent.appendChild(pre);
          }
        }

        wrapper.remove();
      }
    );
  };
};

const INLINE_IMAGE_SRC_PATTERN =
  /img\.shields\.io|badgen\.net|badge\.fury\.io|coveralls\.io\/repos|codecov\.io\/gh\/.*\/graph\/badge|twemoji|\/emoji\/|res\.wx\.qq\.com\/mpres\/htmledition\/images\/icon/i;

function isObviouslyInlineImage(img: HTMLImageElement): boolean {
  const widthAttr = Number(img.getAttribute('width'));
  const heightAttr = Number(img.getAttribute('height'));
  if ((widthAttr > 0 && widthAttr <= 48) || (heightAttr > 0 && heightAttr <= 48)) {
    return true;
  }
  const src = img.getAttribute('src') || '';
  if (src && INLINE_IMAGE_SRC_PATTERN.test(src)) {
    return true;
  }
  return img.closest('h1, h2, h3, h4, h5, h6, code, pre, kbd') !== null;
}

function isSmallNaturalImage(img: HTMLImageElement): boolean {
  const { naturalWidth, naturalHeight } = img;
  if (naturalWidth <= 0 || naturalHeight <= 0) return false;
  return (
    (naturalWidth <= 64 && naturalHeight <= 64) ||
    (naturalHeight <= 32 && naturalWidth <= 200)
  );
}

export const ArticleReader: React.FC = () => {
  const { t } = useTranslation();
  const { uiState, settings, feeds, updateSettings, setUIState, updateFeedLocal } = useAppStore();

  const [article, setArticle] = useState<Article | null>(null);
  const [isLoadingDocument, setIsLoadingDocument] = useState(false);
  const [isScrolledPastHeader, setIsScrolledPastHeader] = useState(false);
  const [lightboxImages, setLightboxImages] = useState<LightboxImage[]>([]);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [isTranslating, setIsTranslating] = useState(false);
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [isFetchingFullContent, setIsFetchingFullContent] = useState(false);
  const [fullContentError, setFullContentError] = useState<string | null>(null);
  const [articleDocument, setArticleDocument] = useState<ArticleDocument | null>(null);
  const [artifacts, setArtifacts] = useState<ArticleArtifact[]>([]);
  const [translationView, setTranslationView] = useState<'original' | 'translated' | 'bilingual'>('original');
  const [failedImages, setFailedImages] = useState<Record<string, string>>({});
  const [showToc, setShowToc] = useState(false);
  const [tocHeadings, setTocHeadings] = useState<TocHeading[]>([]);
  const [activeHeadingId, setActiveHeadingId] = useState<string | undefined>();

  const loadSeqRef = useRef(0);
  const imageRefererRetriesRef = useRef<Set<string>>(new Set());
  const autoUpgradedFullContentRef = useRef<Set<string>>(new Set());
  const autoFetchAttemptedRef = useRef<Set<string>>(new Set());
  const contentRef = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);

  const openLinksInNewTab = settings?.openLinksInNewTab !== false;

  // Monotonic race-safe article loader with LRU + IndexedDB document reuse
  const loadArticle = useCallback(
    async (id: string) => {
      const seq = ++loadSeqRef.current;
      setIsLoadingDocument(true);
      try {
        const loadedArticle = await db.articles.get(id);
        if (seq !== loadSeqRef.current) return;
        if (!loadedArticle) {
          setArticle(null);
          return;
        }

        setArticle(loadedArticle);
        setTranslationError(null);
        setIsTranslating(false);

        const memoryHit = getCachedArticleDocument(loadedArticle);
        if (memoryHit) {
          setArticleDocument(memoryHit);
        }

        const [document, storedArtifacts, titleHash] = await Promise.all([
          memoryHit ? Promise.resolve(memoryHit) : getOrBuildArticleDocument(loadedArticle),
          getArticleArtifacts(id),
          hashText(loadedArticle.title.trim()),
        ]);
        if (seq !== loadSeqRef.current) return;

        const currentSettings = useAppStore.getState().settings;
        const targetLanguage = currentSettings?.translationTargetLanguage?.trim() || 'zh-CN';
        const validArtifacts = storedArtifacts.filter(artifact => {
          if (artifact.kind === 'title-translation') {
            return artifact.titleHash === titleHash && artifact.targetLanguage === targetLanguage;
          }
          if (!document || artifact.contentHash !== document.contentHash) return false;
          if (artifact.kind === 'body-translation') {
            const provider = currentSettings?.bodyTranslationProvider ?? 'ai';
            const modelMatches =
              provider === 'google'
                ? artifact.model === 'google-translate'
                : !!currentSettings &&
                  isArtifactFromConfiguredProvider(
                    artifact,
                    getConfiguredAIProviders(currentSettings)
                  );
            return (
              artifact.titleHash === titleHash &&
              artifact.targetLanguage === targetLanguage &&
              artifact.provider === provider &&
              modelMatches
            );
          }
          return true;
        });

        setArticleDocument(document);
        setArtifacts(validArtifacts);
        if (
          !validArtifacts.some(
            artifact => artifact.kind === 'body-translation' && artifact.status === 'completed'
          )
        ) {
          setTranslationView('original');
        }
      } finally {
        if (seq === loadSeqRef.current) {
          setIsLoadingDocument(false);
        }
      }
    },
    []
  );

  // Switch article: reset scroll position immediately + load with race guard
  useEffect(() => {
    if (viewportRef.current) {
      viewportRef.current.scrollTop = 0;
    }
    if (progressBarRef.current) {
      progressBarRef.current.style.transform = 'scaleX(0)';
    }
    setIsScrolledPastHeader(false);
    setTranslationError(null);
    setIsTranslating(false);
    setSummaryError(null);
    setFullContentError(null);
    setArticleDocument(null);
    setArtifacts([]);
    setTranslationView(settings?.defaultTranslationView ?? 'original');
    setFailedImages({});
    setLightboxIndex(null);
    setLightboxImages([]);
    setTocHeadings([]);
    imageRefererRetriesRef.current.clear();

    if (uiState.selectedArticleId) {
      void loadArticle(uiState.selectedArticleId);
    } else {
      loadSeqRef.current += 1;
      setIsLoadingDocument(false);
      setArticle(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uiState.selectedArticleId, loadArticle]);

  // Listen for external article updates (read/star/summary)
  useEffect(() => {
    return subscribeArticleUpdated(({ id, updates }) => {
      setArticle(prev => {
        if (!prev || prev.id !== id) return prev;
        return { ...prev, ...updates };
      });
    });
  }, []);

  // Compositor-only 2px reading progress bar + active TOC heading tracking (zero React re-renders for progress!)
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let rafId: number | null = null;

    const updateProgress = () => {
      rafId = null;
      const maxScroll = viewport.scrollHeight - viewport.clientHeight;
      const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, viewport.scrollTop / maxScroll)) : 0;
      if (progressBarRef.current) {
        progressBarRef.current.style.transform = `scaleX(${ratio})`;
      }
      const passed = viewport.scrollTop > 160;
      setIsScrolledPastHeader(prev => (prev === passed ? prev : passed));
      if (tocHeadings.length >= 3 && contentRef.current) {
        const containerTop = viewport.getBoundingClientRect().top + 80;
        let currentId: string | undefined;
        for (const h of tocHeadings) {
          const el = contentRef.current.querySelector<HTMLElement>(`#${CSS.escape(h.id)}`);
          if (el && el.getBoundingClientRect().top <= containerTop) {
            currentId = h.id;
          }
        }
        setActiveHeadingId(prev => (prev === currentId ? prev : currentId ?? tocHeadings[0]?.id));
      }
    };

    const onScroll = () => {
      if (rafId === null) {
        rafId = requestAnimationFrame(updateProgress);
      }
    };

    viewport.addEventListener('scroll', onScroll, { passive: true });
    updateProgress();
    return () => {
      viewport.removeEventListener('scroll', onScroll);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [article?.id, tocHeadings]);

  const updateArtifact = useCallback((artifact: ArticleArtifact) => {
    setArtifacts(previous => [
      ...previous.filter(item => item.kind !== artifact.kind),
      artifact,
    ]);
  }, []);

  const handleGenerateSummary = useCallback(async () => {
    if (!article || isSummarizing) return;
    const targetId = article.id;
    setIsSummarizing(true);
    setSummaryError(null);
    try {
      const { summary, artifact } = await summarizeArticle({ articleId: targetId });
      if (useAppStore.getState().uiState.selectedArticleId !== targetId) return;
      setArticle(prev => (prev && prev.id === targetId ? { ...prev, summary } : prev));
      if (artifact) updateArtifact(artifact);
      emitArticleUpdated(targetId, { summary });
    } catch (error) {
      if (useAppStore.getState().uiState.selectedArticleId === targetId) {
        setSummaryError(error instanceof Error ? error.message : '生成摘要失败');
      }
    } finally {
      setIsSummarizing(false);
    }
  }, [article, isSummarizing, updateArtifact]);

  const handleToggleStar = useCallback(async () => {
    if (!article) return;
    const newStarred = !article.isStarred;
    const starredAt = newStarred ? Date.now() : undefined;
    await db.articles.update(article.id, { isStarred: newStarred, starredAt });
    setArticle(prev => (prev ? { ...prev, isStarred: newStarred, starredAt } : prev));
    emitArticleUpdated(
      article.id,
      { isStarred: newStarred, starredAt },
      { isStarred: article.isStarred }
    );
  }, [article]);

  const handleToggleRead = useCallback(async () => {
    if (!article) return;
    const newIsRead = !article.isRead;
    const result = await persistReadStatus(article.id, newIsRead);
    if (!result) return;
    updateFeedLocal(result.feedId, { unreadCount: result.unreadCount });
    setArticle(prev => (prev ? { ...prev, isRead: newIsRead, readAt: result.readAt } : prev));
    emitArticleUpdated(
      article.id,
      { isRead: newIsRead, readAt: result.readAt },
      { isRead: article.isRead }
    );
    await updateUnreadBadge();
  }, [article, updateFeedLocal]);

  const handleOpenLink = useCallback(() => {
    if (!article?.link) return;
    if (openLinksInNewTab) {
      window.open(article.link, '_blank', 'noopener,noreferrer');
    } else {
      window.location.href = article.link;
    }
  }, [article?.link, openLinksInNewTab]);

  const handleFetchFullContent = useCallback(
    async (force = false, mode: 'auto' | 'manual' = 'manual') => {
      if (!article?.link || isFetchingFullContent) return;
      if (article.fullContent && !force) return;
      const targetId = article.id;

      setIsFetchingFullContent(true);
      setFullContentError(null);
      try {
        const html = await fetchFullContent(article.link);
        if (
          mode === 'auto' &&
          !shouldAcceptAutoFullContent(article.content || article.description, html)
        ) {
          return;
        }
        await db.articles.update(targetId, { fullContent: html });
        invalidateArticleDocumentCache(targetId);

        const updated: Article = { ...article, fullContent: html };
        const document = await getOrBuildArticleDocument(updated, true);

        if (useAppStore.getState().uiState.selectedArticleId !== targetId) return;
        setArticle(updated);
        setArticleDocument(document);
        setArtifacts(previous => previous.filter(item => item.kind === 'title-translation'));
        setTranslationView(settings?.defaultTranslationView ?? 'original');
        emitArticleUpdated(targetId, { fullContent: html });
      } catch (err) {
        if (useAppStore.getState().uiState.selectedArticleId === targetId) {
          const message = err instanceof Error ? err.message : t('articleReader.fullContentError');
          setFullContentError(message);
        }
      } finally {
        setIsFetchingFullContent(false);
      }
    },
    [article, isFetchingFullContent, settings?.defaultTranslationView, t]
  );

  const handleRestoreRssContent = useCallback(async () => {
    if (!article || !article.fullContent) return;
    const hasOriginal = Boolean(article.content?.trim() || article.description?.trim());
    if (!hasOriginal) return;

    const targetId = article.id;
    autoFetchAttemptedRef.current.add(targetId);
    await db.articles.update(targetId, { fullContent: undefined });
    invalidateArticleDocumentCache(targetId);

    const restored: Article = { ...article, fullContent: undefined };
    const document = await getOrBuildArticleDocument(restored, true);
    if (useAppStore.getState().uiState.selectedArticleId !== targetId) return;
    setArticle(restored);
    setArticleDocument(document);
    setFullContentError(null);
    emitArticleUpdated(targetId, { fullContent: undefined });
  }, [article]);

  // Auto-fetch full content when configured on feed or globally, or upgrade legacy HelloGitHub extractions once
  useEffect(() => {
    if (!article) return;
    if (
      article.fullContent &&
      article.link &&
      isHelloGitHubPeriodicalUrl(article.link) &&
      !article.fullContent.includes('data-hg-volume') &&
      !autoUpgradedFullContentRef.current.has(article.id)
    ) {
      autoUpgradedFullContentRef.current.add(article.id);
      void handleFetchFullContent(true, 'manual');
      return;
    }
    if (article.fullContent) return;
    if (autoFetchAttemptedRef.current.has(article.id)) return;
    if (isAutoFullContentBlockedUrl(article.link)) return;
    const feed = feeds.find(f => f.id === article.feedId);
    if (!feed?.fullContentFetch && !settings?.autoFetchFullContent) return;
    autoFetchAttemptedRef.current.add(article.id);
    void handleFetchFullContent(false, 'auto');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [article?.id, feeds, settings?.autoFetchFullContent]);

  const translationTargetLanguage = useMemo(() => {
    if (!settings?.enableTranslation) return undefined;
    return settings.translationTargetLanguage?.trim() || 'zh-CN';
  }, [settings]);

  const translationSourceLanguage = useMemo(() => {
    if (!settings?.enableTranslation) return undefined;
    return settings.translationSourceLanguage?.trim() || undefined;
  }, [settings]);

  const titleTranslationArtifact = useMemo(
    () => artifacts.find(item => item.kind === 'title-translation' && item.status === 'completed'),
    [artifacts]
  );
  const bodyTranslationArtifact = useMemo(
    () => artifacts.find(item => item.kind === 'body-translation' && item.status === 'completed'),
    [artifacts]
  );
  const attentionArtifact = useMemo(
    () => artifacts.find(item => item.kind === 'attention-analysis' && item.status === 'completed'),
    [artifacts]
  );

  const titleTranslation = titleTranslationArtifact?.data as TitleTranslationData | undefined;
  const bodyTranslation = bodyTranslationArtifact?.data as BodyTranslationData | undefined;
  const attentionAnalysis = attentionArtifact?.data as AttentionAnalysisData | undefined;
  const translatedTitle = bodyTranslation?.translatedTitle || titleTranslation?.translatedTitle;
  const displayedTitle =
    translationView === 'original' ? article?.title : translatedTitle || article?.title;

  const handleTranslateFullArticle = useCallback(
    async (force = false) => {
      if (!article || !translationTargetLanguage || !settings?.enableTranslation || isTranslating) {
        return;
      }
      if (!articleDocument?.blocks.length) {
        setTranslationError(t('articleReader.noTranslatableContent'));
        return;
      }

      const targetId = article.id;
      setIsTranslating(true);
      setTranslationError(null);
      try {
        const artifact =
          settings.bodyTranslationProvider === 'google'
            ? await translateArticleWithGoogle({
                articleId: targetId,
                targetLanguage: translationTargetLanguage,
                sourceLanguage: translationSourceLanguage,
                force,
              })
            : await translateArticleBodyWithAI({
                articleId: targetId,
                targetLanguage: translationTargetLanguage,
                force,
              });
        if (useAppStore.getState().uiState.selectedArticleId !== targetId) return;
        updateArtifact(artifact);
        setTranslationView('translated');
      } catch (error) {
        if (useAppStore.getState().uiState.selectedArticleId === targetId) {
          setTranslationError(
            error instanceof Error ? error.message : t('articleReader.translationFailed')
          );
        }
      } finally {
        setIsTranslating(false);
      }
    },
    [
      article,
      articleDocument?.blocks.length,
      isTranslating,
      settings?.bodyTranslationProvider,
      settings?.enableTranslation,
      t,
      translationSourceLanguage,
      translationTargetLanguage,
      updateArtifact,
    ]
  );

  useEffect(() => {
    if (!article || !articleDocument || !settings?.translationAutoFetch) return;
    if (!settings.enableTranslation || bodyTranslation || isTranslating) return;
    void handleTranslateFullArticle();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [article?.id, articleDocument?.contentHash, settings?.translationAutoFetch, bodyTranslation]);

  useEffect(() => {
    if (!article || !articleDocument || !settings?.enableAI || !settings.aiAutoAnalyzeOnOpen) return;
    if (attentionAnalysis || isSummarizing) return;
    void handleGenerateSummary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [article?.id, articleDocument?.contentHash, settings?.enableAI, settings?.aiAutoAnalyzeOnOpen, attentionAnalysis]);

  // Keyboard commands routed to ArticleReader
  useEffect(() => {
    return subscribeAppCommand(command => {
      if (!article) return;
      switch (command) {
        case 'toggle-star':
          void handleToggleStar();
          break;
        case 'toggle-read':
          void handleToggleRead();
          break;
        case 'open-original':
          handleOpenLink();
          break;
        case 'fetch-full':
          void handleFetchFullContent(!!article.fullContent);
          break;
        case 'summarize':
          if (settings?.enableAI) void handleGenerateSummary();
          break;
        case 'toggle-translate':
          if (bodyTranslation) {
            setTranslationView(prev =>
              prev === 'original' ? 'translated' : prev === 'translated' ? 'bilingual' : 'original'
            );
          } else if (settings?.enableTranslation) {
            void handleTranslateFullArticle();
          }
          break;
        default:
          break;
      }
    });
  }, [
    article,
    bodyTranslation,
    handleFetchFullContent,
    handleGenerateSummary,
    handleOpenLink,
    handleToggleRead,
    handleToggleStar,
    handleTranslateFullArticle,
    settings?.enableAI,
    settings?.enableTranslation,
  ]);

  const translatedBlockMap = useMemo(
    () => new Map(bodyTranslation?.blocks.map(block => [block.blockId, block.translatedText]) || []),
    [bodyTranslation]
  );

  const blockBasedContent = useMemo(() => {
    if (!articleDocument || translationView === 'original' || !bodyTranslation) return null;
    return buildTranslatedDocumentHtml(articleDocument, translatedBlockMap, translationView);
  }, [articleDocument, translationView, bodyTranslation, translatedBlockMap]);

  const renderedContentHtml = articleDocument?.canonicalHtml || '';
  const activeHtml = blockBasedContent || renderedContentHtml;
  const copyLabel = t('articleReader.copy');
  const copiedLabel = t('articleReader.copied');
  const copyFailedLabel = t('articleReader.copyFailed');

  // DOM enhancements — keyed by primitive `activeHtml` and label strings so lightbox,
  // referer retry, TOC, and code copy ALWAYS work across original, translated, bilingual,
  // and freshly fetched full content without re-running on function-identity churn!
  useEffect(() => {
    if (!article || !activeHtml) return;
    const container = contentRef.current;
    if (!container) return;

    const anchors = Array.from(container.querySelectorAll<HTMLAnchorElement>('a'));
    const anchorClickHandlers = new Map<HTMLAnchorElement, (event: MouseEvent) => void>();
    anchors.forEach(anchor => {
      const rawHref = anchor.getAttribute('href')?.trim() || '';
      if (rawHref.startsWith('#')) {
        anchor.removeAttribute('target');
        anchor.removeAttribute('rel');
        const onAnchorClick = (event: MouseEvent) => {
          event.preventDefault();
          const targetId = rawHref.slice(1);
          if (!targetId) return;
          let decodedId = targetId;
          try {
            decodedId = decodeURIComponent(targetId);
          } catch {
            // ignore malformed URI component
          }
          const escaped = CSS.escape(decodedId);
          const target =
            container.querySelector<HTMLElement>(`[id="${escaped}"]`) ||
            container.querySelector<HTMLElement>(`[name="${escaped}"]`);
          target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        };
        anchorClickHandlers.set(anchor, onAnchorClick);
        anchor.addEventListener('click', onAnchorClick);
      } else if (openLinksInNewTab) {
        anchor.setAttribute('target', '_blank');
        anchor.setAttribute('rel', 'noopener noreferrer');
      } else {
        anchor.removeAttribute('target');
      }
      anchor.classList.add('article-link');
    });

    // Extract TOC headings & assign deduplicated deterministic anchor IDs
    const headingEls = Array.from(container.querySelectorAll<HTMLElement>('h1, h2, h3'));
    const headings: TocHeading[] = [];
    const usedIds = new Set<string>();
    headingEls.forEach((el, index) => {
      const text = (el.textContent || '').trim();
      if (!text) return;
      const baseId = el.id?.trim() || `article-heading-${index}`;
      let uniqueId = baseId;
      let suffix = 2;
      while (usedIds.has(uniqueId)) {
        uniqueId = `${baseId}-${suffix}`;
        suffix += 1;
      }
      usedIds.add(uniqueId);
      el.id = uniqueId;
      const level = el.tagName === 'H1' ? 1 : el.tagName === 'H2' ? 2 : 3;
      headings.push({ id: uniqueId, text, level });
    });
    setTocHeadings(headings);
    setActiveHeadingId(headings[0]?.id);

    // Gallery lightbox, inline image classification, LCP priority & referer fallback
    const images = Array.from(container.querySelectorAll<HTMLImageElement>('img'));

    const openLightboxForImage = (targetImage: HTMLImageElement) => {
      const contentImgs = Array.from(
        container.querySelectorAll<HTMLImageElement>(
          'img.article-image:not(.article-image-inline):not(.article-image-failed)'
        )
      );
      const gallery: LightboxImage[] = contentImgs.map(img => ({
        src: img.currentSrc || img.getAttribute('src') || img.src,
        alt: img.alt || undefined,
      }));
      const idx = contentImgs.indexOf(targetImage);
      if (idx === -1) return;
      setLightboxImages(gallery);
      setLightboxIndex(idx);
    };

    const recoverFailedImage = async (target: HTMLImageElement) => {
      const src = target.currentSrc || target.getAttribute('src') || target.src;
      if (!src) return;

      if (target.dataset.refererRetry === '1') {
        delete target.dataset.refererRetry;
        if (!isImageRefererOriginVerified(src)) {
          void clearImageReferer(src).catch(() => {});
        }
        setFailedImages(previous => ({ ...previous, [src]: target.alt || '' }));
        target.classList.add('article-image-failed');
        return;
      }

      if (!imageRefererRetriesRef.current.has(src)) {
        imageRefererRetriesRef.current.add(src);
        const normalized = normalizeImageUrl(src);
        if (normalized !== src) {
          target.referrerPolicy = 'no-referrer';
          target.removeAttribute('srcset');
          target.removeAttribute('src');
          requestAnimationFrame(() => {
            target.src = normalized;
          });
          return;
        }

        if (article.link && shouldUseArticleUrlAsReferer(src, article.link)) {
          try {
            await enableImageReferer(src, article.link);
            target.dataset.refererRetry = '1';
            target.removeAttribute('srcset');
            target.removeAttribute('src');
            requestAnimationFrame(() => {
              target.src = src;
            });
            return;
          } catch (error) {
            console.error('Failed to enable image referer fallback:', error);
          }
        } else {
          await clearImageReferer(src).catch(() => {});
          target.referrerPolicy = 'no-referrer';
          target.removeAttribute('srcset');
          target.removeAttribute('src');
          requestAnimationFrame(() => {
            target.src = src;
          });
          return;
        }
      }

      setFailedImages(previous => ({ ...previous, [src]: target.alt || '' }));
      target.classList.add('article-image-failed');
    };

    const handleImageError = (event: Event) => {
      void recoverFailedImage(event.currentTarget as HTMLImageElement);
    };

    const imageClickHandlers = new Map<HTMLImageElement, (event: Event) => void>();
    const imageKeyHandlers = new Map<HTMLImageElement, (event: KeyboardEvent) => void>();
    const imageLoadHandlers = new Map<HTMLImageElement, () => void>();

    const downgradeToInlineImage = (image: HTMLImageElement) => {
      image.classList.remove('article-image');
      image.classList.add('article-image-inline');
      image.removeAttribute('role');
      image.removeAttribute('tabindex');
      const onClick = imageClickHandlers.get(image);
      const onKeyDown = imageKeyHandlers.get(image);
      if (onClick) {
        image.removeEventListener('click', onClick);
        imageClickHandlers.delete(image);
      }
      if (onKeyDown) {
        image.removeEventListener('keydown', onKeyDown);
        imageKeyHandlers.delete(image);
      }
    };

    let contentImageIndex = 0;
    images.forEach(image => {
      image.setAttribute('decoding', 'async');
      if (!image.getAttribute('referrerpolicy')) {
        image.setAttribute('referrerpolicy', 'no-referrer');
      }

      if (isObviouslyInlineImage(image)) {
        image.classList.remove('article-image');
        image.classList.add('article-image-inline');
        image.removeAttribute('role');
        image.removeAttribute('tabindex');
        return;
      }

      if (contentImageIndex === 0) {
        // Elevate LCP candidate image priority; never combine fetchpriority="high" with loading="lazy"
        image.setAttribute('fetchpriority', 'high');
        image.removeAttribute('loading');
      } else {
        image.setAttribute('loading', 'lazy');
        image.removeAttribute('fetchpriority');
      }
      contentImageIndex += 1;

      image.classList.remove('article-image-inline');
      image.classList.add('article-image');
      image.setAttribute('role', 'button');
      image.setAttribute('tabindex', '0');

      const onClick = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        openLightboxForImage(image);
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          openLightboxForImage(image);
        }
      };
      const onLoad = () => {
        const loadedSrc = image.currentSrc || image.getAttribute('src') || image.src;
        if (image.dataset.refererRetry === '1' && loadedSrc) {
          markImageRefererOriginVerified(loadedSrc);
        }
        delete image.dataset.refererRetry;
        image.classList.remove('article-image-failed');
        if (loadedSrc) {
          setFailedImages(previous => {
            if (!(loadedSrc in previous)) return previous;
            const next = { ...previous };
            delete next[loadedSrc];
            return next;
          });
        }
        if (isSmallNaturalImage(image)) {
          downgradeToInlineImage(image);
        }
      };

      imageClickHandlers.set(image, onClick);
      imageKeyHandlers.set(image, onKeyDown);
      imageLoadHandlers.set(image, onLoad);
      image.addEventListener('click', onClick);
      image.addEventListener('keydown', onKeyDown);
      image.addEventListener('load', onLoad);
      image.addEventListener('error', handleImageError);

      if (image.complete) {
        if (image.naturalWidth > 0 && isSmallNaturalImage(image)) {
          downgradeToInlineImage(image);
        } else if (image.naturalWidth === 0 && (image.currentSrc || image.getAttribute('src'))) {
          void recoverFailedImage(image);
        }
      }
    });

    const videos = Array.from(container.querySelectorAll<HTMLVideoElement>('video'));
    videos.forEach(video => {
      video.classList.add('article-media');
      video.setAttribute('controls', 'true');
      video.setAttribute('playsinline', 'true');
      video.setAttribute('preload', 'metadata');
    });

    const iframes = Array.from(container.querySelectorAll<HTMLIFrameElement>('iframe'));
    iframes.forEach(frame => {
      frame.classList.add('article-embed');
      frame.setAttribute('loading', 'lazy');
      frame.setAttribute('allowfullscreen', 'true');
    });

    const codeBlocks = Array.from(container.querySelectorAll<HTMLElement>('pre, code, samp, kbd'));
    codeBlocks.forEach(block => block.classList.add('article-code'));

    const cleanupCodeBlocks = enhanceCodeBlocks(container, {
      copy: copyLabel,
      copied: copiedLabel,
      failed: copyFailedLabel,
    });

    const mathElements = Array.from(
      container.querySelectorAll<HTMLElement>('math, .math, .katex-display, .MathJax')
    );
    mathElements.forEach(el => el.classList.add('article-math'));

    return () => {
      anchors.forEach(anchor => {
        const onAnchorClick = anchorClickHandlers.get(anchor);
        if (onAnchorClick) anchor.removeEventListener('click', onAnchorClick);
      });
      images.forEach(image => {
        const onClick = imageClickHandlers.get(image);
        const onKeyDown = imageKeyHandlers.get(image);
        const onLoad = imageLoadHandlers.get(image);
        if (onClick) image.removeEventListener('click', onClick);
        if (onKeyDown) image.removeEventListener('keydown', onKeyDown);
        if (onLoad) image.removeEventListener('load', onLoad);
        image.removeEventListener('error', handleImageError);
      });
      cleanupCodeBlocks();
    };
  }, [article?.id, article?.link, activeHtml, openLinksInNewTab, copyLabel, copiedLabel, copyFailedLabel]);

  // AI Attention Highlights overlay on original view
  useEffect(() => {
    if (!attentionAnalysis || !settings?.showAttentionHighlights || blockBasedContent) return;
    const container = contentRef.current;
    if (!container) return;
    const marks: HTMLElement[] = [];

    for (const highlight of attentionAnalysis.highlights) {
      const block = container.querySelector<HTMLElement>(`[data-block-id="${highlight.blockId}"]`);
      if (!block) continue;
      const fullText = block.textContent || '';
      const targetStart = fullText.indexOf(highlight.quote);
      if (targetStart < 0) {
        block.classList.add('article-highlight-block');
        block.title = highlight.explanation;
        continue;
      }
      const targetEnd = targetStart + highlight.quote.length;
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      let offset = 0;
      let startNode: Text | null = null;
      let startOffset = 0;
      let endNode: Text | null = null;
      let endOffset = 0;
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const nextOffset = offset + node.data.length;
        if (!startNode && targetStart >= offset && targetStart <= nextOffset) {
          startNode = node;
          startOffset = targetStart - offset;
        }
        if (targetEnd >= offset && targetEnd <= nextOffset) {
          endNode = node;
          endOffset = targetEnd - offset;
          break;
        }
        offset = nextOffset;
      }
      if (!startNode || !endNode) continue;
      const range = document.createRange();
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset);
      const mark = document.createElement('mark');
      mark.className = `article-ai-highlight article-ai-highlight-${highlight.category}`;
      mark.title = highlight.explanation;
      try {
        range.surroundContents(mark);
        marks.push(mark);
      } catch {
        block.classList.add('article-highlight-block');
        block.title = highlight.explanation;
      }
    }

    return () => {
      marks.forEach(mark => mark.replaceWith(...Array.from(mark.childNodes)));
      container.querySelectorAll('.article-highlight-block').forEach(block => {
        block.classList.remove('article-highlight-block');
        block.removeAttribute('title');
      });
      container.normalize();
    };
  }, [attentionAnalysis, settings?.showAttentionHighlights, renderedContentHtml, blockBasedContent]);

  const currentFeed = useMemo(
    () => (article ? feeds.find(f => f.id === article.feedId) : undefined),
    [article, feeds]
  );

  const readingMinutes = useMemo(() => {
    if (attentionAnalysis?.readingGuide?.estimatedMinutes) {
      return attentionAnalysis.readingGuide.estimatedMinutes;
    }
    if (!articleDocument) return 1;
    const sample = articleDocument.blocks.slice(0, 3).map(b => b.text).join(' ');
    return estimateReadingMinutes(articleDocument.textLength, isMostlyCjk(sample));
  }, [articleDocument, attentionAnalysis]);

  const translationInfo = useMemo(() => {
    if (translationView === 'original' || !bodyTranslationArtifact?.generatedAt) return null;
    const translatedAt = new Date(bodyTranslationArtifact.generatedAt).toLocaleString();
    const provider = bodyTranslationArtifact.provider === 'ai' ? 'AI' : 'Google';
    const language = bodyTranslation?.detectedSourceLanguage
      ? ` · ${t('articleReader.detectedLang', { lang: bodyTranslation.detectedSourceLanguage.toUpperCase() })}`
      : '';
    return `${provider} 翻译 · ${translatedAt}${language}`;
  }, [translationView, bodyTranslationArtifact, bodyTranslation, t]);

  const mergedTags = useMemo(() => {
    const set = new Set<string>();
    article?.tags?.forEach(tag => set.add(tag));
    article?.summary?.tags?.forEach(tag => set.add(tag));
    return Array.from(set);
  }, [article?.tags, article?.summary?.tags]);

  const handleJumpToHeading = (id: string) => {
    const el = contentRef.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setActiveHeadingId(id);
  };

  if (!article) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-surface-paper px-6 text-center">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-rail text-ink-muted">
          <BookOpen className="h-5 w-5" />
        </div>
        <p className="font-editorial-serif text-lg font-medium text-ink-primary">
          {t('articleReader.selectArticle')}
        </p>
        <p className="mt-1.5 text-xs text-ink-muted">{t('articleReader.selectArticleHint')}</p>
      </div>
    );
  }

  const fontFamilyClass = resolveFontFamilyClass(settings?.fontFamily);
  const widthClass = CONTENT_WIDTH_CLASS[settings?.contentWidth ?? 'standard'];
  const fontSizeClass = FONT_SIZE_CLASS[settings?.fontSize ?? 'medium'];
  const isZen = Boolean(uiState.zenMode);

  return (
    <div className="h-full flex flex-col bg-surface-paper relative">
      {/* 2px Compositor Reading Progress Bar */}
      <div className="h-[2px] w-full flex-shrink-0 bg-transparent overflow-hidden">
        <div
          ref={progressBarRef}
          aria-hidden="true"
          className="reader-progress-bar h-full w-full bg-editorial-accent"
          style={{ transform: 'scaleX(0)' }}
        />
      </div>

      {/* Slim 44px Sticky Utility Bar */}
      <header className="h-11 flex-shrink-0 border-b border-hairline bg-surface-paper/95 backdrop-blur-sm px-4 flex items-center justify-between gap-2">
        <div className="min-w-0 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setUIState({ zenMode: !isZen })}
            title={isZen ? t('toolbar.exitZenMode') : t('toolbar.zenMode')}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink-primary"
          >
            {isZen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>

          {isZen && (
            <div className="flex items-center gap-0.5 mr-1">
              <button
                type="button"
                onClick={() => dispatchAppCommand('prev-article')}
                title={t('shortcuts.prevArticle')}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => dispatchAppCommand('next-article')}
                title={t('shortcuts.nextArticle')}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}

          {isScrolledPastHeader && displayedTitle ? (
            <div className="min-w-0 flex items-center gap-1.5 text-xs text-ink-primary">
              {currentFeed && settings?.showFeedIcons !== false && (
                <FeedIcon favicon={currentFeed.favicon} title={currentFeed.title} size="xs" />
              )}
              <span className="truncate font-medium">{displayedTitle}</span>
            </div>
          ) : (
            currentFeed && (
              <div className="min-w-0 flex items-center gap-1.5 text-xs text-ink-secondary">
                {settings?.showFeedIcons !== false && (
                  <FeedIcon favicon={currentFeed.favicon} title={currentFeed.title} size="xs" />
                )}
                <span className="truncate max-w-[180px] font-medium">{currentFeed.title}</span>
                <span className="text-ink-muted">·</span>
                <span className="tabular-nums flex-shrink-0 text-ink-muted">
                  {t('articleReader.readingTime', { minutes: readingMinutes })}
                </span>
              </div>
            )
          )}
        </div>

        <div className="flex items-center gap-1 flex-shrink-0">
          {/* Translation Controls */}
          {!settings?.enableTranslation ? (
            <button
              type="button"
              onClick={() =>
                window.open(chrome.runtime?.getURL?.('options.html#translation-settings'), '_blank')
              }
              title="在设置中选择 AI 或 Google 翻译方式"
              className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink-primary"
            >
              <Languages className="h-3.5 w-3.5" />
            </button>
          ) : !bodyTranslation ? (
            <button
              type="button"
              onClick={() => void handleTranslateFullArticle()}
              disabled={isTranslating}
              title={`${t('articleReader.translate')} (t)`}
              className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary disabled:opacity-45"
            >
              <Languages className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">
                {isTranslating ? t('articleReader.translating') : t('articleReader.translate')}
              </span>
            </button>
          ) : (
            <div className="inline-flex items-center gap-1">
              <div className="inline-flex rounded-lg border border-hairline bg-surface-rail p-0.5">
                {(['original', 'translated', 'bilingual'] as const).map(mode => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setTranslationView(mode)}
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors',
                      translationView === mode
                        ? 'bg-surface-elevated text-editorial-accent shadow-xs'
                        : 'text-ink-muted hover:text-ink-primary'
                    )}
                  >
                    {mode === 'original' ? '原文' : mode === 'translated' ? '译文' : '双语'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void handleTranslateFullArticle(true)}
                disabled={isTranslating}
                title="重新翻译"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-hover hover:text-ink-primary disabled:opacity-45"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', isTranslating && 'animate-spin')} />
              </button>
            </div>
          )}

          {/* Full Content */}
          {article.link && (
            <div className="inline-flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => void handleFetchFullContent(!!article.fullContent, 'manual')}
                disabled={isFetchingFullContent}
                title={
                  article.fullContent
                    ? t('articleReader.refetchFullContent')
                    : `${t('articleReader.fetchFullContent')} (f)`
                }
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors disabled:opacity-45',
                  article.fullContent
                    ? 'bg-editorial-accent-soft text-editorial-accent'
                    : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
                )}
              >
                <FileText className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">
                  {isFetchingFullContent
                    ? t('articleReader.fetchingFullContent')
                    : article.fullContent
                      ? t('articleReader.fullContentFetched')
                      : t('articleReader.fetchFullContent')}
                </span>
              </button>
              {article.fullContent && Boolean(article.content?.trim() || article.description?.trim()) && (
                <button
                  type="button"
                  onClick={() => void handleRestoreRssContent()}
                  title={t('articleReader.restoreRssContent')}
                  aria-label={t('articleReader.restoreRssContent')}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink-primary"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {/* AI Summary Trigger */}
          {settings?.enableAI && (
            <button
              type="button"
              onClick={() => void handleGenerateSummary()}
              disabled={isSummarizing}
              title="AI 摘要 (a)"
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors disabled:opacity-45',
                article.summary
                  ? 'text-editorial-accent hover:bg-editorial-accent-soft'
                  : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
              )}
            >
              <Sparkles className={cn('h-3.5 w-3.5', isSummarizing && 'animate-pulse')} />
            </button>
          )}

          {/* Outline TOC toggle (visible when article has >= 3 headings) */}
          {tocHeadings.length >= 3 && (
            <button
              type="button"
              onClick={() => setShowToc(prev => !prev)}
              title={t('articleReader.outline')}
              className={cn(
                'inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors',
                showToc
                  ? 'bg-editorial-accent-soft text-editorial-accent'
                  : 'text-ink-muted hover:bg-surface-hover hover:text-ink-primary'
              )}
            >
              <ListTree className="h-3.5 w-3.5" />
            </button>
          )}

          {/* Appearance Popover */}
          <ReaderAppearancePopover settings={settings} onUpdateSettings={updateSettings} />

          <span className="mx-0.5 h-4 w-px bg-hairline" />

          {/* Read / Unread */}
          <button
            type="button"
            onClick={() => void handleToggleRead()}
            title={`${article.isRead ? t('articleList.markUnread') : t('articleList.markRead')} (m)`}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink-primary"
          >
            {article.isRead ? <Mail className="h-3.5 w-3.5" /> : <MailOpen className="h-3.5 w-3.5 text-editorial-accent" />}
          </button>

          {/* Star */}
          <button
            type="button"
            onClick={() => void handleToggleStar()}
            title={`${article.isStarred ? t('articleReader.unstar') : t('articleReader.star')} (s)`}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-hover hover:text-amber-500"
          >
            <Star
              className={cn(
                'h-4 w-4 transition-colors',
                article.isStarred && 'fill-amber-500 text-amber-500'
              )}
            />
          </button>

          {/* Open Original */}
          {article.link && (
            <button
              type="button"
              onClick={handleOpenLink}
              title={`${t('articleReader.openInNewTab')} (o)`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink-primary"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      {/* Main Reader Area + Optional TOC Drawer */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <ScrollArea className="flex-1" viewportRef={viewportRef}>
          <div className={cn('mx-auto w-full px-6 sm:px-10 py-10 sm:py-12', widthClass)}>
            {/* Editorial Article Header inside scrolling paper */}
            <div className="mb-8 pb-6 border-b border-hairline">
              <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted">
                {currentFeed && (
                  <span className="font-semibold uppercase tracking-wider text-editorial-accent">
                    {currentFeed.title}
                  </span>
                )}
                {article.author && (
                  <>
                    <span>·</span>
                    <span className="text-ink-secondary">{article.author}</span>
                  </>
                )}
                <span>·</span>
                <time className="tabular-nums">{formatRelativeTime(article.pubDate)}</time>
                {article.link && (
                  <>
                    <span>·</span>
                    <a
                      href={article.link}
                      target={openLinksInNewTab ? '_blank' : undefined}
                      rel={openLinksInNewTab ? 'noopener noreferrer' : undefined}
                      className="article-link"
                    >
                      {t('articleReader.viewOriginal')}
                    </a>
                  </>
                )}
              </div>

              <h1
                className={cn(
                  'text-[26px] sm:text-[31px] font-semibold leading-[1.26] tracking-[-0.02em] text-ink-primary',
                  fontFamilyClass
                )}
                style={{ textWrap: 'balance' } as React.CSSProperties}
              >
                {displayedTitle}
              </h1>

              {translatedTitle && translationView !== 'original' && (
                <p className="mt-2 text-sm text-ink-muted" title="原标题">
                  {article.title}
                </p>
              )}

              {mergedTags.length > 0 && (
                <div className="mt-4 flex flex-wrap gap-1.5">
                  {mergedTags.map(tag => (
                    <span
                      key={tag}
                      className="rounded-full border border-hairline bg-surface-rail px-2.5 py-0.5 text-[11px] font-medium text-ink-secondary"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Subtle Notices (no noisy debug pills!) */}
            {translationInfo && (
              <div className="mb-5 rounded-xl border border-hairline bg-surface-rail px-3.5 py-2 text-xs text-ink-secondary">
                {translationInfo}
              </div>
            )}

            {translationError && (
              <div className="mb-5 rounded-xl border border-red-300/60 bg-red-50/70 px-3.5 py-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
                {translationError}
              </div>
            )}

            {fullContentError && (
              <div className="mb-5 rounded-xl border border-amber-300/60 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
                {t('articleReader.fullContentError')}: {fullContentError}
              </div>
            )}

            {articleDocument?.completeness.level === 'low' && !article.fullContent && article.link && (
              <div className="mb-6 flex items-center justify-between gap-3 rounded-xl border border-hairline bg-surface-rail/80 px-4 py-2.5 text-xs text-ink-secondary">
                <span>{t('articleReader.incompleteNotice')}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleFetchFullContent(false)}
                  disabled={isFetchingFullContent}
                  className="h-7 gap-1.5"
                >
                  <FileText className="h-3.5 w-3.5" />
                  {isFetchingFullContent
                    ? t('articleReader.fetchingFullContent')
                    : t('articleReader.fetchFullContent')}
                </Button>
              </div>
            )}

            {/* Editorial AI Summary Card */}
            {settings?.enableAI && (article.summary || isSummarizing || summaryError) && (
              <section className="mb-8 rounded-2xl border border-hairline-strong bg-surface-rail/70 p-5">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-editorial-accent" />
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-primary">
                      AI 摘要
                    </h3>
                    {attentionAnalysis && settings?.showArticleQuality && (
                      <span className="rounded-full bg-surface-elevated border border-hairline px-2 py-0.5 text-[10px] font-medium text-ink-secondary">
                        质量：{attentionAnalysis.quality.level === 'high' ? '高' : attentionAnalysis.quality.level === 'medium' ? '中' : '低'}
                      </span>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleGenerateSummary()}
                    disabled={isSummarizing}
                    className="h-7 text-xs"
                  >
                    {isSummarizing ? '生成中...' : '重新生成'}
                  </Button>
                </div>

                {article.summary ? (
                  <>
                    <div className="text-sm text-ink-primary leading-relaxed space-y-1.5">
                      {article.summary.text.split('\n').map((line, i) => {
                        const trimmed = line.trim();
                        if (!trimmed) return null;
                        if (trimmed.startsWith('- ')) {
                          return (
                            <p
                              key={i}
                              className="pl-3.5 relative before:content-[''] before:absolute before:left-0 before:top-2.5 before:h-1 before:w-1 before:rounded-full before:bg-editorial-accent"
                            >
                              {trimmed.slice(2)}
                            </p>
                          );
                        }
                        return <p key={i}>{trimmed}</p>;
                      })}
                    </div>
                    {attentionAnalysis?.overview && (
                      <p className="mt-3 border-t border-hairline pt-2.5 text-xs text-ink-muted">
                        阅读提示：{attentionAnalysis.overview}
                      </p>
                    )}
                    {attentionAnalysis &&
                      settings?.showArticleQuality &&
                      attentionAnalysis.quality.reasons.length > 0 && (
                        <p className="mt-1.5 text-xs text-ink-muted">
                          质量依据：{attentionAnalysis.quality.reasons.join('；')}
                        </p>
                      )}
                  </>
                ) : summaryError ? (
                  <p className="text-xs text-red-600 dark:text-red-400">{summaryError}</p>
                ) : (
                  <div className="space-y-2">
                    <div className="h-3.5 w-3/4 rounded skeleton-shimmer" />
                    <div className="h-3.5 w-full rounded skeleton-shimmer" />
                    <div className="h-3.5 w-2/3 rounded skeleton-shimmer" />
                  </div>
                )}
              </section>
            )}

            {/* Article Body */}
            {activeHtml ? (
              <article
                ref={contentRef}
                className={cn('article-content', fontFamilyClass, fontSizeClass)}
                dangerouslySetInnerHTML={{ __html: activeHtml }}
              />
            ) : isLoadingDocument ? (
              <div className="space-y-3 py-2" aria-busy="true">
                <div className="h-4 w-5/6 rounded skeleton-shimmer" />
                <div className="h-4 w-full rounded skeleton-shimmer" />
                <div className="h-4 w-11/12 rounded skeleton-shimmer" />
                <div className="h-4 w-3/4 rounded skeleton-shimmer" />
              </div>
            ) : (
              <p className="text-sm text-ink-muted">{t('articleReader.noContent')}</p>
            )}

            {/* Failed image recovery helpers */}
            {Object.keys(failedImages).length > 0 && (
              <div className="mt-6 space-y-2">
                {Object.entries(failedImages).map(([src, alt]) => (
                  <div
                    key={src}
                    className="rounded-xl border border-amber-300/60 bg-amber-50/60 p-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-amber-300"
                  >
                    图片加载失败：{alt || '无图片说明'}
                    <div className="mt-1.5 flex gap-3">
                      <button
                        type="button"
                        onClick={() => window.open(src, '_blank', 'noopener,noreferrer')}
                        className="underline font-medium"
                      >
                        打开原图
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const image = contentRef.current?.querySelector<HTMLImageElement>(
                            `img[src="${CSS.escape(src)}"]`
                          );
                          if (image) {
                            image.classList.remove('article-image-failed');
                            image.removeAttribute('src');
                            requestAnimationFrame(() => {
                              image.src = src;
                            });
                          }
                          setFailedImages(previous => {
                            const next = { ...previous };
                            delete next[src];
                            return next;
                          });
                        }}
                        className="underline font-medium"
                      >
                        重试
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Subtle editorial colophon footer */}
            <footer className="mt-14 pt-6 border-t border-hairline flex items-center justify-between text-xs text-ink-muted">
              <span>{currentFeed?.title || ''}</span>
              {article.link && (
                <button
                  type="button"
                  onClick={handleOpenLink}
                  className="inline-flex items-center gap-1 text-ink-secondary hover:text-editorial-accent transition-colors"
                >
                  <span>{t('articleReader.viewOriginal')}</span>
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}
            </footer>
          </div>
        </ScrollArea>

        {showToc && (
          <ArticleToc
            headings={tocHeadings}
            activeId={activeHeadingId}
            onSelect={handleJumpToHeading}
            onClose={() => setShowToc(false)}
          />
        )}
      </div>

      {/* Floating Back-to-Top button */}
      <button
        type="button"
        onClick={() => viewportRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}
        title={t('articleReader.backToTop')}
        aria-label={t('articleReader.backToTop')}
        aria-hidden={!isScrolledPastHeader}
        tabIndex={isScrolledPastHeader ? 0 : -1}
        className={cn(
          'absolute bottom-6 right-6 z-20 inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline-strong bg-surface-elevated/90 text-ink-secondary shadow-md backdrop-blur transition-all duration-200 hover:bg-surface-hover hover:text-ink-primary',
          isScrolledPastHeader
            ? 'opacity-100 translate-y-0 pointer-events-auto'
            : 'opacity-0 translate-y-2 pointer-events-none'
        )}
      >
        <ArrowUp className="h-4 w-4" />
      </button>

      <ImageLightbox
        images={lightboxImages}
        activeIndex={lightboxIndex}
        onIndexChange={setLightboxIndex}
        onClose={() => setLightboxIndex(null)}
      />
    </div>
  );
};
