import { describe, expect, it } from 'vitest';
import {
  LruCache,
  estimateReadingMinutes,
  extractExcerpt,
  extractFirstImageUrl,
  formatDate,
  getLocalDateString,
  normalizeImageUrl,
  stripHtml,
} from './index';

describe('zero-DOM HTML utilities', () => {
  it('strips HTML tags, scripts, styles, comments and decodes entities without DOM access', () => {
    const html = `
      <!-- comment -->
      <style>.a { color: red; }</style>
      <script>window.evil = 1;</script>
      <p>Hello &amp; <strong>World</strong> &mdash; &#x27;Test&#x27; &lt;code&gt;</p>
      <img src="https://tracker.invalid/pixel.png" />
    `;
    const result = stripHtml(html);
    expect(result).toBe("Hello & World — 'Test' <code>");
    expect(result).not.toContain('window.evil');
    expect(result).not.toContain('color: red');
  });

  it('extracts concise excerpts quickly even on huge documents', () => {
    const huge = '<p>' + 'A'.repeat(20_000) + '</p>';
    const excerpt = extractExcerpt(huge, 120);
    expect(excerpt.length).toBeLessThanOrEqual(123);
    expect(excerpt.endsWith('...')).toBe(true);
  });

  it('extracts the first valid article image URL and skips placeholders/trackers/unsafe URIs', () => {
    const html = `
      <img src="javascript:alert(1)">
      <img src="https://example.com/pixel.gif" width="1" height="1">
      <img src="https://example.com/spacer.png">
      <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-src="/hero.jpg">
      <img src="https://example.com/second.jpg">
    `;
    expect(extractFirstImageUrl(html, 'https://blog.example/posts/1')).toBe('https://blog.example/hero.jpg');
  });

  it('returns undefined when no valid image exists', () => {
    expect(extractFirstImageUrl('<p>No images here</p>')).toBeUndefined();
    expect(extractFirstImageUrl('<img src="javascript:void(0)">')).toBeUndefined();
  });

  it('skips hidden WeChat share logo images (e.g. wx_img) when extracting thumbnails', () => {
    const html = `
      <p><img id="wx_img" src="https://www.qbitai.com/wp-content/uploads/imgs/qbitai-logo-1.png" width="400" height="400"></p>
      <p><img class="wechat-share" src="https://example.com/share-logo.png"></p>
      <p><img src="https://i.qbitai.com/wp-content/uploads/2026/12/cover.webp"></p>
    `;
    expect(extractFirstImageUrl(html, 'https://www.qbitai.com/2026/12/517454.html')).toBe(
      'https://i.qbitai.com/wp-content/uploads/2026/12/cover.webp'
    );
  });

  it('normalizes jintiankansha proxy URLs and upgrades WeChat image hosts to HTTPS', () => {
    expect(
      normalizeImageUrl(
        'http://img2.jintiankansha.me/get?src=http://mmbiz.qpic.cn/sz_mmbiz_png/abc/640?wx_fmt=png&from=appmsg'
      )
    ).toBe('https://mmbiz.qpic.cn/sz_mmbiz_png/abc/640?wx_fmt=png&from=appmsg');

    expect(
      normalizeImageUrl(
        'https://img2.jintiankansha.me/get?src=http%3A%2F%2Fmmbiz.qpic.cn%2Fmmbiz_png%2Fxyz%2F640%3Fwx_fmt%3Dpng%26from%3Dappmsg'
      )
    ).toBe('https://mmbiz.qpic.cn/mmbiz_png/xyz/640?wx_fmt=png&from=appmsg');

    expect(normalizeImageUrl('http://mmbiz.qpic.cn/sz_mmbiz_jpg/foo/640?wx_fmt=jpeg')).toBe(
      'https://mmbiz.qpic.cn/sz_mmbiz_jpg/foo/640?wx_fmt=jpeg'
    );

    expect(normalizeImageUrl('https://example.com/image.png')).toBe('https://example.com/image.png');
  });

  it('unwraps wechat2rss img-proxy URLs for WeChat image hosts without touching other proxy targets', () => {
    expect(
      normalizeImageUrl(
        'https://wechat2rss.bestblogs.dev/img-proxy/?k=f5a9bcb2&u=https%3A%2F%2Fmmbiz.qpic.cn%2Fsz_mmbiz_jpg%2Fabc%2F0%3Fwx_fmt%3Djpeg'
      )
    ).toBe('https://mmbiz.qpic.cn/sz_mmbiz_jpg/abc/0?wx_fmt=jpeg');

    expect(
      normalizeImageUrl(
        'https://wechat2rss.bestblogs.dev/img-proxy/?k=1234&u=http%3A%2F%2Fmmbiz.qpic.cn%2Fmmbiz_png%2Fdef%2F640%3Fwx_fmt%3Dpng'
      )
    ).toBe('https://mmbiz.qpic.cn/mmbiz_png/def/640?wx_fmt=png');

    expect(
      normalizeImageUrl(
        'https://other.example.com/img-proxy/?u=https%3A%2F%2Fcdn.example.com%2Fphoto.png'
      )
    ).toBe('https://other.example.com/img-proxy/?u=https%3A%2F%2Fcdn.example.com%2Fphoto.png');
  });

  it('unwraps jintiankansha proxy URLs and skips 1px tracking images in extractFirstImageUrl', () => {
    const html = `
      <img width="1px" height="1px" src="http://www.jintiankansha.me/rss_static/114115/ECybEB84xe" style="width: 1px; height: 1px;" />
      <img src="http://img2.jintiankansha.me/get?src=http://mmbiz.qpic.cn/sz_mmbiz_png/cover/640?wx_fmt=png&amp;from=appmsg" />
    `;
    expect(extractFirstImageUrl(html, 'http://weixin.sogou.com/weixin?type=2&query=test')).toBe(
      'https://mmbiz.qpic.cn/sz_mmbiz_png/cover/640?wx_fmt=png&from=appmsg'
    );
  });
});

describe('date, reading time, and LRU utilities', () => {
  it('formats local calendar date string YYYY-MM-DD', () => {
    const date = new Date(2026, 0, 5, 0, 30, 0); // Jan 5 2026 00:30 local
    expect(getLocalDateString(date)).toBe('2026-01-05');
  });

  it('clamps future timestamps and localizes zh/en relative times', () => {
    const future = Date.now() + 300_000;
    expect(formatDate(future, 'zh')).toBe('刚刚');
    expect(formatDate(future, 'en')).toBe('Just now');

    const fiveMinsAgo = Date.now() - 5 * 60_000;
    expect(formatDate(fiveMinsAgo, 'zh')).toBe('5 分钟前');
    expect(formatDate(fiveMinsAgo, 'en')).toBe('5m ago');
  });

  it('estimates reading time sensibly for CJK and Latin text', () => {
    expect(estimateReadingMinutes(0)).toBe(1);
    expect(estimateReadingMinutes(1200, true)).toBeGreaterThanOrEqual(3);
    expect(estimateReadingMinutes(2500, false)).toBeGreaterThanOrEqual(2);
  });

  it('evicts least-recently-used entries in LruCache', () => {
    const cache = new LruCache<string, number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.get('a')).toBe(1); // refresh 'a'
    cache.set('c', 3); // evicts 'b'
    expect(cache.has('b')).toBe(false);
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
  });
});
