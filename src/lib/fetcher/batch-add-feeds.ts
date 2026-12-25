import { normalizeFeedUrlForCompare } from './feed-discovery';
import { getAllFeeds } from '@/lib/storage/db';
import { feedFetcher } from '@/lib/fetcher/feed-fetcher';

/**
 * 批量添加订阅源的结果。
 *
 * 三个桶分开返回：成功的、因 URL 已存在而跳过的、以及失败的。
 * 界面需要把「跳过」和「失败」分别列出来提示用户 —— 跳过不是错误，
 * 但用户确实想知道自己填的那行为什么没生效。
 */
export interface BatchAddEntryInput {
  name?: string;
  url: string;
}

export interface BatchAddSharedOptions {
  folderId?: string;
  fullContentFetch?: boolean;
  updateInterval?: number;
}

export interface BatchAddResult {
  added: { url: string; title: string }[];
  skipped: { url: string; title?: string }[];
  failed: { url: string; title?: string; error: string }[];
}

/**
 * 逐条添加订阅源，单条失败不影响其他条。
 *
 * 串行执行而不是并行：每个订阅源都要抓一次 RSS 并写库，
 * 并行会把目标站点和 IndexedDB 事务同时打满，收益远小于风险。
 */
export async function addFeedsInBatch(
  entries: BatchAddEntryInput[],
  options: BatchAddSharedOptions = {}
): Promise<BatchAddResult> {
  const result: BatchAddResult = { added: [], skipped: [], failed: [] };
  // 同一次提交里重复填写的 URL 也要去重，否则会连续加两条一模一样的
  const known = new Map((await getAllFeeds()).map(feed => [normalizeFeedUrlForCompare(feed.url), feed.title]));

  for (const entry of entries) {
    const url = entry.url.trim();
    const name = entry.name?.trim();
    if (!url) continue;

    const dedupeKey = normalizeFeedUrlForCompare(url);
    if (known.has(dedupeKey)) {
      result.skipped.push({ url, title: name || known.get(dedupeKey) });
      continue;
    }
    known.set(dedupeKey, name || url);

    try {
      await feedFetcher.subscribe(url, options.folderId, {
        customTitle: name || undefined,
        fullContentFetch: options.fullContentFetch ?? false,
        updateInterval: options.updateInterval ?? 0,
      });
      // 这里拿不到 RSS 自带标题，用用户填写的名称或 URL 代表即可
      result.added.push({ url, title: name || url });
    } catch (error) {
      result.failed.push({
        url,
        title: name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return result;
}
