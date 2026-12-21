/** 供组件使用的翻译函数签名（i18next 的 t 的简化形式） */
export type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * 把「最近更新时间」格式化成当前语言的人类可读文案。
 *
 * 只按分钟 / 小时 / 天分级，不再对超过一个月的旧时间切换成具体日期：
 * Feedbro 的参考界面对 68 天、192 天也仍然显示为「N 天」，保持一致。
 */
export function formatFeedUpdateAge(
  timestamp: number | undefined,
  t: Translate
): string {
  if (!timestamp) return t('feedUpdate.never');

  const diff = Math.max(0, Date.now() - timestamp);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return t('feedUpdate.justNow');
  if (diff < hour) return t('feedUpdate.minutesAgo', { count: Math.floor(diff / minute) });
  if (diff < day) return t('feedUpdate.hoursAgo', { count: Math.floor(diff / hour) });
  return t('feedUpdate.daysAgo', { count: Math.floor(diff / day) });
}
