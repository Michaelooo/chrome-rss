import type { Article } from '@/types';

/**
 * 弹窗未读列表的范围模式。
 *
 * - `all`   全部未读，不限新旧。与顶部未读总数一致。
 * - `time`  只取最近若干天发布的文章里的未读。语义是「最近这段时间更新了什么」。
 * - `count` 只取最近发布的若干篇文章里的未读。按篇数而非时间，
 *           避免订阅源更新频率差异大时高频源把低频源挤掉。
 *
 * `time` 与 `count` 都存在「范围内恰好都已读」而显示空列表的可能，
 * 这是模式本身的定义行为，不是缺陷；需要「一条不漏」时用 `all`。
 */
export type PopupUnreadMode = 'all' | 'time' | 'count';

/** `count` 模式扫描的文章篇数 */
export const POPUP_RECENT_SCAN_ARTICLES = 50;

/** `time` 模式的时间窗口（天） */
export const POPUP_RECENT_TIME_WINDOW_DAYS = 7;

/**
 * 按模式挑出候选未读文章，结果按发布时间倒序。
 *
 * 抽成纯函数便于测试三种模式的边界；调用方负责从数据库取数。
 * `now` 显式传入而不是内部取 Date.now()，测试才能稳定。
 */
export function filterPopupUnreadCandidates(
  articles: Article[],
  mode: PopupUnreadMode,
  now: number,
  recentCount = POPUP_RECENT_SCAN_ARTICLES,
  recentDays = POPUP_RECENT_TIME_WINDOW_DAYS
): Article[] {
  // 先按时间倒序，后续各模式都依赖这个顺序
  const sorted = [...articles].sort((a, b) => b.pubDate - a.pubDate);

  if (mode === 'count') {
    return sorted.slice(0, recentCount).filter(a => !a.isRead);
  }

  if (mode === 'time') {
    const cutoff = now - recentDays * 24 * 60 * 60 * 1000;
    return sorted.filter(a => !a.isRead && a.pubDate >= cutoff);
  }

  return sorted.filter(a => !a.isRead);
}
