import { describe, expect, it } from 'vitest';
import {
  POPUP_RECENT_SCAN_ARTICLES,
  POPUP_RECENT_TIME_WINDOW_DAYS,
  filterPopupUnreadCandidates,
} from './popup-unread';
import type { Article } from '@/types';

function article(id: string, pubDate: number, isRead = false): Article {
  return {
    id,
    feedId: 'f1',
    title: id,
    link: `https://e.test/${id}`,
    pubDate,
    guid: id,
    isRead,
    isStarred: false,
    createdAt: pubDate,
  };
}

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 4);

describe('filterPopupUnreadCandidates', () => {
  describe('all 模式', () => {
    it('保留全部未读，无论多旧', () => {
      const list = [
        article('a', NOW),
        article('b', NOW - 400 * DAY), // 一年多以前
      ];
      expect(filterPopupUnreadCandidates(list, 'all', NOW)).toHaveLength(2);
    });

    it('过滤掉已读', () => {
      const list = [article('a', NOW), article('b', NOW, true)];
      expect(filterPopupUnreadCandidates(list, 'all', NOW).map(a => a.id)).toEqual(['a']);
    });

    it('按发布时间倒序', () => {
      const list = [article('old', NOW - DAY), article('new', NOW)];
      expect(filterPopupUnreadCandidates(list, 'all', NOW).map(a => a.id)).toEqual(['new', 'old']);
    });
  });

  describe('time 模式', () => {
    it('只保留时间窗口内的未读', () => {
      const list = [
        article('inside', NOW - 1 * DAY),
        article('outside', NOW - (POPUP_RECENT_TIME_WINDOW_DAYS + 1) * DAY),
      ];
      expect(filterPopupUnreadCandidates(list, 'time', NOW).map(a => a.id)).toEqual(['inside']);
    });

    it('窗口边界上的文章保留', () => {
      const list = [article('edge', NOW - POPUP_RECENT_TIME_WINDOW_DAYS * DAY)];
      expect(filterPopupUnreadCandidates(list, 'time', NOW)).toHaveLength(1);
    });

    it('已读文章即使在新窗口内也排除', () => {
      const list = [article('read', NOW - DAY, true)];
      expect(filterPopupUnreadCandidates(list, 'time', NOW)).toHaveLength(0);
    });
  });

  describe('count 模式', () => {
    it('只在最近 N 篇里找未读', () => {
      // 生成 60 篇：最新 50 篇全已读，更早 10 篇未读
      const list: Article[] = [];
      for (let i = 0; i < 60; i += 1) {
        list.push(article(`a${i}`, NOW - i * 1000, i < 50));
      }
      // 最近 50 篇都已读 → 结果为空，这是该模式的定义行为
      expect(filterPopupUnreadCandidates(list, 'count', NOW)).toHaveLength(0);
    });

    it('最近 N 篇里有未读时正常返回', () => {
      const list: Article[] = [];
      for (let i = 0; i < 60; i += 1) {
        list.push(article(`a${i}`, NOW - i * 1000, i < 10));
      }
      const result = filterPopupUnreadCandidates(list, 'count', NOW);
      // 第 10~49 篇未读，都在最近 50 篇内
      expect(result).toHaveLength(40);
    });

    it('扫描范围不超过设定的篇数', () => {
      // 200 篇全未读，count 模式只应扫进最近 N 篇
      const list: Article[] = [];
      for (let i = 0; i < 200; i += 1) {
        list.push(article(`a${i}`, NOW - i * 1000));
      }
      const result = filterPopupUnreadCandidates(list, 'count', NOW);
      expect(result).toHaveLength(POPUP_RECENT_SCAN_ARTICLES);
      // 且确实是最新的那批
      expect(result[0].id).toBe('a0');
      expect(result[result.length - 1].id).toBe(`a${POPUP_RECENT_SCAN_ARTICLES - 1}`);
    });
  });

  it('空列表返回空数组', () => {
    expect(filterPopupUnreadCandidates([], 'all', NOW)).toEqual([]);
    expect(filterPopupUnreadCandidates([], 'time', NOW)).toEqual([]);
    expect(filterPopupUnreadCandidates([], 'count', NOW)).toEqual([]);
  });
});
