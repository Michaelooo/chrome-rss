import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatFeedUpdateAge } from './feed-update';

const translate = (key: string, options?: Record<string, unknown>) =>
  options && 'count' in options ? `${key}:${options.count}` : key;

describe('formatFeedUpdateAge', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00+08:00'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('没有时间时显示「从未更新」', () => {
    expect(formatFeedUpdateAge(undefined, translate)).toBe('feedUpdate.never');
  });

  it('一分钟内显示「刚刚」', () => {
    const now = Date.now();
    expect(formatFeedUpdateAge(now - 30_000, translate)).toBe('feedUpdate.justNow');
  });

  it('按分钟、小时、天分级', () => {
    const now = Date.now();
    expect(formatFeedUpdateAge(now - 5 * 60_000, translate)).toBe(
      'feedUpdate.minutesAgo:5'
    );
    expect(formatFeedUpdateAge(now - 3 * 60 * 60_000, translate)).toBe(
      'feedUpdate.hoursAgo:3'
    );
    expect(formatFeedUpdateAge(now - 2 * 24 * 60 * 60_000, translate)).toBe(
      'feedUpdate.daysAgo:2'
    );
  });

  it('超过一个月仍按天显示（与 Feedbro 一致）', () => {
    const now = Date.now();
    expect(formatFeedUpdateAge(now - 192 * 24 * 60 * 60_000, translate)).toBe(
      'feedUpdate.daysAgo:192'
    );
  });
});
