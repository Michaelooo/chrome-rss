import { beforeEach, describe, expect, it } from 'vitest';
import {
  isImageRefererOriginVerified,
  markImageRefererOriginVerified,
  resetVerifiedRefererOrigins,
  shouldUseArticleUrlAsReferer,
} from './image-referer';

describe('shouldUseArticleUrlAsReferer', () => {
  it('rejects search/aggregator redirect article URLs', () => {
    expect(
      shouldUseArticleUrlAsReferer(
        'https://cdn.example.com/a.png',
        'http://weixin.sogou.com/weixin?type=2&query=test'
      )
    ).toBe(false);
    expect(
      shouldUseArticleUrlAsReferer(
        'https://cdn.example.com/a.png',
        'https://plink.anyfeeder.com/weixin/almosthuman2014'
      )
    ).toBe(false);
    expect(
      shouldUseArticleUrlAsReferer(
        'https://cdn.example.com/a.png',
        'https://wechat2rss.bestblogs.dev/feed/123'
      )
    ).toBe(false);
    expect(
      shouldUseArticleUrlAsReferer(
        'https://cdn.example.com/a.png',
        'https://news.google.com/rss/articles/123'
      )
    ).toBe(false);
  });

  it('rejects image hosts that break with external Referer headers', () => {
    expect(
      shouldUseArticleUrlAsReferer(
        'https://mmbiz.qpic.cn/sz_mmbiz_png/abc/640?wx_fmt=png',
        'https://example.com/post/1'
      )
    ).toBe(false);
    expect(
      shouldUseArticleUrlAsReferer(
        'http://img2.jintiankansha.me/get?src=http://mmbiz.qpic.cn/a',
        'https://example.com/post/1'
      )
    ).toBe(false);
    expect(
      shouldUseArticleUrlAsReferer(
        'https://wechat2rss.bestblogs.dev/img-proxy/?k=abc&u=https%3A%2F%2Fmmbiz.qpic.cn%2Fa',
        'https://example.com/post/1'
      )
    ).toBe(false);
  });

  it('allows normal article URLs as Referer for ordinary image hosts', () => {
    expect(
      shouldUseArticleUrlAsReferer(
        'https://img.example.org/uploads/photo.jpg',
        'https://blog.example.org/2026/12/post'
      )
    ).toBe(true);
  });

  it('returns false for missing or non-http URLs', () => {
    expect(shouldUseArticleUrlAsReferer('', 'https://blog.example.org/post')).toBe(false);
    expect(shouldUseArticleUrlAsReferer('https://img.example.org/a.jpg', '')).toBe(false);
    expect(shouldUseArticleUrlAsReferer('data:image/png;base64,aaa', 'https://blog.example.org/post')).toBe(false);
  });
});

describe('verified image referer origins', () => {
  beforeEach(() => {
    resetVerifiedRefererOrigins();
  });

  it('tracks verified origins so a single 404 does not invalidate working rules', () => {
    const workingImg = 'https://cdnfile.sspai.com/2026/12/hero.png';
    const brokenImg = 'https://cdnfile.sspai.com/2026/12/missing.png';
    const otherOrigin = 'https://other.example.com/img.png';

    expect(isImageRefererOriginVerified(brokenImg)).toBe(false);
    markImageRefererOriginVerified(workingImg);
    expect(isImageRefererOriginVerified(brokenImg)).toBe(true);
    expect(isImageRefererOriginVerified(otherOrigin)).toBe(false);
  });
});
