/** 侧栏条目可选底色：浅色系，保证文字可读 */
export const ITEM_BACKGROUND_COLORS = [
  '#fef2f2',
  '#fee2e2',
  '#fff7ed',
  '#ffedd5',
  '#fed7aa',
  '#fefce8',
  '#fef9c3',
  '#fde68a',
  '#f0fdf4',
  '#dcfce7',
  '#bbf7d0',
  '#eff6ff',
  '#dbeafe',
  '#bfdbfe',
  '#faf5ff',
  '#ede9fe',
  '#ddd6fe',
  '#fdf2f8',
  '#fce7f3',
  '#fbcfe8',
  '#f3f4f6',
  '#e5e7eb',
  '#d1d5db',
] as const;

/** 文字颜色候选 */
export const ITEM_TEXT_COLORS = [
  '#111827',
  '#374151',
  '#6b7280',
  '#ffffff',
  '#7f1d1d',
  '#9a3412',
  '#854d0e',
  '#166534',
  '#1e3a8a',
  '#4c1d95',
  '#831843',
  '#000000',
] as const;

/** 根据底色计算可读的文字颜色（浅底用深字，深底用白字） */
export function readableTextColor(background: string | undefined): string | undefined {
  if (!background) return undefined;
  const hex = background.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return undefined;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 150 ? '#1f2937' : '#f9fafb';
}
