import type {
  ArticleArtifact,
  ArticleSummary,
  AttentionAnalysisData,
  BodyTranslationData,
  Digest,
} from '@/types';
import type {
  BodyTranslationResponse,
} from '@/types/messages';


export async function summarizeArticle(payload: { articleId: string }): Promise<{
  summary: ArticleSummary;
  artifact?: ArticleArtifact & { data?: AttentionAnalysisData };
}> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    throw new Error('AI 摘要在当前环境下不可用');
  }
  const response = await chrome.runtime.sendMessage({
    type: 'SUMMARIZE_ARTICLE',
    payload,
  });
  if (!response || !response.success) {
    throw new Error(response?.error || '生成摘要失败');
  }
  return {
    summary: response.summary as ArticleSummary,
    artifact: response.artifact as ArticleArtifact & { data?: AttentionAnalysisData } | undefined,
  };
}


async function sendAIMessage<T extends { success: boolean; error?: string }>(message: unknown): Promise<T> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    throw new Error('AI 功能在当前环境下不可用');
  }
  const response = await chrome.runtime.sendMessage(message) as T;
  if (!response?.success) throw new Error(response?.error || 'AI 请求失败');
  return response;
}

export async function translateArticleBodyWithAI(payload: {
  articleId: string;
  targetLanguage: string;
  force?: boolean;
}): Promise<ArticleArtifact & { data?: BodyTranslationData }> {
  const response = await sendAIMessage<BodyTranslationResponse>({
    type: 'TRANSLATE_BODY_AI',
    payload,
  });
  if (!response.artifact) throw new Error('正文翻译结果为空');
  return response.artifact;
}

export async function generateDigest(): Promise<Digest> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    throw new Error('每日简报在当前环境下不可用');
  }
  const response = await chrome.runtime.sendMessage({
    type: 'GENERATE_DIGEST',
  });
  if (!response || !response.success) {
    throw new Error(response?.error || '生成简报失败');
  }
  return response.digest as Digest;
}
