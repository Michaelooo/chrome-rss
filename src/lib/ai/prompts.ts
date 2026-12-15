import type { ChatMessage } from './client';

const MAX_CONTENT_LENGTH = 6000;

export function buildSummarizePrompt(
  title: string,
  content: string,
  blocks: Array<{ id: string; type: string; text: string }> = []
): ChatMessage[] {
  const truncated = content.length > MAX_CONTENT_LENGTH
    ? content.slice(0, MAX_CONTENT_LENGTH) + '...'
    : content;

  return [
    {
      role: 'system',
      content: `你是一个克制、可核验的信息提取助手。无论文章是什么语言，输出必须全部使用中文。

你的任务是生成结构化摘要，并识别支撑摘要的少量原文依据：

1. summary 字段必须包含以下三个部分，用换行符分隔：
   - 第一段：2-3句话概括文章的核心主题和背景
   - 第二段：列出 4-8 个关键要点，每个要点独占一行，以"- "开头，要点必须包含具体的数据、技术细节、人名或事实
   - 第三段：1-2句话总结文章的结论、影响或意义
2. tags 字段提取 3-5 个关键词标签。
3. highlights 最多 6 处，只选择能支撑关键观点的结论、证据或行动建议。quote 必须逐字复制自对应 block，blockId 必须来自输入；没有带 ID 的 blocks 时返回空数组。
4. quality 和 readingGuide 用于帮助用户判断阅读价值，不要夸大文章质量，也不要让整篇文章都成为重点。

summary 总长度应在 200-500 字之间。只返回纯 JSON，不允许添加 markdown 代码围栏或其他文字：
{"summary":"核心概括\\n\\n- 关键要点\\n\\n结论与意义","tags":[],"overview":"一句话阅读提示","highlights":[{"id":"h1","blockId":"","quote":"","importance":"high|medium|low","category":"conclusion|evidence|action","explanation":"该原文支撑了哪个关键观点"}],"quality":{"level":"high|medium|low","evidenceDensity":"high|medium|low","reasons":[]},"readingGuide":{"estimatedMinutes":1,"priorityBlockIds":[],"skippableBlockIds":[]}}`,
    },
    {
      role: 'user',
      content: JSON.stringify({ title, content: truncated, blocks }),
    },
  ];
}



interface DigestInput {
  index?: number;
  title: string;
  summary: string;
  feedTitle: string;
  feedId: string;
  articleId: string;
  link: string;
  pubDate?: number;
}

export function buildDigestPrompt(articles: DigestInput[]): ChatMessage[] {
  const hasIds = articles.some(article => Boolean(article.articleId));
  const userContent = hasIds
    ? JSON.stringify(
        articles.map((article, idx) => ({
          index: article.index ?? idx + 1,
          articleId: article.articleId,
          title: article.title,
          summary: article.summary,
          feedTitle: article.feedTitle,
        }))
      )
    : articles
        .map(
          (a, i) =>
            `${i + 1}. ${a.title}\n   摘要: ${a.summary}\n   来源: ${a.feedTitle}`
        )
        .join('\n');

  return [
    {
      role: 'system',
      content: `你是一位克制、专业的中文科技与资讯主编。以下是过去 24 小时内的 RSS 文章列表（每条均带有唯一 articleId 和 index）。请从中筛选出 6-12 条（若总数不足则尽量精选）最具信息增量的内容，按重要性排序，合并同质新闻。

每条信息包含：
- articleId: 必须逐字复制输入中的 articleId
- index: 对应输入序号
- title: 凝练准确的中文编辑标题（不要重复原文标题）
- summary: 2-3 句话的核心要点描述，提炼关键事实、数据或观点
- reason: 1 句话说明为什么值得关注或对读者有何影响
- tags: 1-3 个关键词标签
- importance: "high" | "medium" | "low"（high=重要必读, medium=推荐关注, low=一般了解）

请严格返回纯 JSON 对象（不允许添加 markdown 代码围栏或其他文字），无论原文是什么语言，全部使用自然准确的简体中文：
{"overview":"2-3 句话概括今日整体趋势与核心脉络","themes":["主题1","主题2","主题3"],"items":[]}`,
    },
    {
      role: 'user',
      content: userContent,
    },
  ];
}


export interface TitleTranslationInput {
  articleId: string;
  title: string;
}

export function buildTitleTranslationPrompt(
  articles: TitleTranslationInput[],
  targetLanguage: string
): ChatMessage[] {
  return [
    {
      role: 'system',
      content: `你是专业标题翻译助手。将输入标题忠实翻译为 ${targetLanguage}，符合中文技术文章标题习惯，保留产品名、模型名和常用技术术语。不得夸张或改写事实。只返回 JSON 数组，每项包含 articleId 和 translatedTitle。`,
    },
    { role: 'user', content: JSON.stringify(articles) },
  ];
}

export function buildBodyTranslationPrompt(
  blocks: Array<{ blockId: string; type: string; text: string }>,
  targetLanguage: string
): ChatMessage[] {
  return [
    {
      role: 'system',
      content: `你是专业文章翻译助手。将每个 block 的 text 忠实、自然地翻译为 ${targetLanguage}。技术术语保持一致，代码内容不要翻译。只返回 JSON 数组，每项严格包含 blockId 和 translatedText，不得遗漏或创造 blockId。`,
    },
    { role: 'user', content: JSON.stringify(blocks) },
  ];
}

export function buildAttentionAnalysisPrompt(
  title: string,
  blocks: Array<{ id: string; type: string; text: string }>
): ChatMessage[] {
  return [
    {
      role: 'system',
      content: `你是克制、可核验的阅读助手。根据带 ID 的原文段落生成中文阅读指南。重点最多 8 处，quote 必须逐字复制自对应 block，blockId 必须来自输入。不要让整篇文章都成为重点。质量只用 high/medium/low，并说明依据。
只返回 JSON：
{"overview":"","tags":[],"highlights":[{"id":"h1","blockId":"","quote":"","importance":"high|medium|low","category":"conclusion|evidence|action","explanation":""}],"quality":{"level":"high|medium|low","evidenceDensity":"high|medium|low","reasons":[]},"readingGuide":{"estimatedMinutes":1,"priorityBlockIds":[],"skippableBlockIds":[]}}`,
    },
    { role: 'user', content: JSON.stringify({ title, blocks }) },
  ];
}


export function parseJSONResponse<T>(raw: string): T {
  // Strip markdown code fences if present
  const cleaned = raw.trim()
    .replace(/^```[a-z]*\s*\n?/i, '')
    .replace(/\n?```\s*$/g, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    // Response may be truncated (finish_reason=length). Try to repair.
    return repairTruncatedJSON<T>(cleaned);
  }
}

function repairTruncatedJSON<T>(raw: string): T {
  const closers: string[] = [];
  let inString = false;
  let escaped = false;
  let lastItemEnd = -1;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') closers.push('}');
    else if (ch === '[') closers.push(']');
    else if (ch === '}' || ch === ']') {
      if (closers.pop() !== ch) throw new SyntaxError('Mismatched JSON delimiters');
    } else if (ch === ',' && closers.length === 1 && closers[0] === ']') {
      lastItemEnd = i;
    }
  }

  const suffix = closers.reverse().join('');
  if (lastItemEnd >= 0) {
    // Keep a complete last value if only the closing delimiters were lost.
    if (!inString) {
      try { return JSON.parse(raw + suffix); } catch { /* Incomplete token or field. */ }
    }
    return JSON.parse(raw.slice(0, lastItemEnd) + ']');
  }
  const prefix = escaped ? raw.slice(0, -1) : raw;
  return JSON.parse(prefix + (inString ? '"' : '') + suffix);
}
