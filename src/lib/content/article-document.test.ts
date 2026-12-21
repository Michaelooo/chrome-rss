// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { Article } from '@/types';
import { buildArticleDocument, selectArticleContent } from './article-document';

function article(overrides: Partial<Article> = {}): Article {
  return {
    id: 'article-1',
    feedId: 'feed-1',
    title: 'Test',
    link: 'https://example.com/posts/1',
    pubDate: 1,
    guid: 'guid-1',
    isRead: false,
    isStarred: false,
    createdAt: 1,
    ...overrides,
  };
}

describe('selectArticleContent', () => {
  it('prefers full content over feed content and description', () => {
    expect(selectArticleContent(article({ fullContent: '<p>full</p>', content: '<p>feed</p>', description: 'desc' })))
      .toEqual({ source: 'fullContent', html: '<p>full</p>' });
  });

  it('ignores blank values', () => {
    expect(selectArticleContent(article({ fullContent: ' ', content: '<p>feed</p>' })))
      .toEqual({ source: 'content', html: '<p>feed</p>' });
  });
});

describe('buildArticleDocument', () => {
  it('restores lazy images, resolves URLs and removes unsafe content', async () => {
    const document = await buildArticleDocument(article({
      content: '<script>alert(1)</script><p onclick="alert(1)">Hello world</p><img src="spacer.gif" data-src="/images/real.png"><a href="javascript:alert(1)">bad</a>',
    }));

    expect(document?.canonicalHtml).not.toContain('<script');
    expect(document?.canonicalHtml).not.toContain('onclick');
    expect(document?.canonicalHtml).not.toContain('javascript:');
    expect(document?.canonicalHtml).toContain('https://example.com/images/real.png');
    expect(document?.blocks[0].id).toMatch(/^b-/);
    expect(document?.completeness.restoredImageCount).toBe(1);
  });

  it('produces stable hashes for the same semantic document', async () => {
    const first = await buildArticleDocument(article({ content: '<p>Hello   world</p>' }));
    const second = await buildArticleDocument(article({ content: '<p>Hello world</p>' }));
    expect(first?.contentHash).toBe(second?.contentHash);
    expect(first?.blocks[0].id).toBe(second?.blocks[0].id);
  });

  it('preserves document structure when rendering translations', async () => {
    const document = await buildArticleDocument(article({
      content: '<figure><img src="/image.png"><figcaption>Caption</figcaption></figure><ul><li>First</li></ul><table><tbody><tr><td>Cell</td></tr></tbody></table>',
    }));
    expect(document).not.toBeNull();
    const translations = new Map(document!.blocks.map(block => [block.id, `T:${block.text}`]));
    const { buildTranslatedDocumentHtml } = await import('./article-document');
    const html = buildTranslatedDocumentHtml(document!, translations, 'bilingual');
    expect(html).toContain('<figure>');
    expect(html).toContain('<img');
    expect(html).toContain('<ul>');
    expect(html).toContain('<table>');
    expect(html).toContain('T:First');
    expect(html).toContain('T:Cell');
  });

  it('recovers svg placeholders, strips tracking pixels, deduplicates leading title, cleans spacers, wraps tables, and preserves ids', async () => {
    const doc = await buildArticleDocument(
      article({
        title: 'Deep Dive Into Streams',
        content: `
          <h1>Deep Dive Into Streams</h1>
          <p>&nbsp;</p>
          <p>First line<br><br><br><br>Second line</p>
          <img src="data:image/svg+xml;utf8,<svg></svg>" data-actualsrc="/img/cover.png" alt="Cover">
          <img src="https://pixel.wp.com/b.gif" width="1" height="1" alt="">
          <table><thead><tr><th>Name</th></tr></thead><tbody><tr><td>Row</td></tr></tbody></table>
          <p id="footnote-1">Footnote text</p>
        `,
      })
    );

    expect(doc).not.toBeNull();
    const parsed = new DOMParser().parseFromString(doc!.canonicalHtml, 'text/html');

    // Duplicate leading H1 matching article.title is removed
    expect(parsed.querySelectorAll('h1')).toHaveLength(0);
    // Empty spacer <p>&nbsp;</p> is removed
    expect(Array.from(parsed.querySelectorAll('p')).some(p => p.textContent?.trim() === '')).toBe(false);
    // 4 consecutive <br> collapsed to 2
    expect(parsed.querySelectorAll('br')).toHaveLength(2);
    // SVG placeholder recovered from data-actualsrc
    const imgs = parsed.querySelectorAll('img');
    expect(imgs).toHaveLength(1);
    expect(imgs[0].getAttribute('src')).toBe('https://example.com/img/cover.png');
    // Table wrapped in accessible scroll region
    const wrapper = parsed.querySelector('.article-table-wrapper');
    expect(wrapper?.getAttribute('role')).toBe('region');
    expect(wrapper?.getAttribute('tabindex')).toBe('0');
    expect(wrapper?.querySelector('table')).toBeTruthy();
    // id preserved for internal #anchor links
    expect(parsed.querySelector('#footnote-1')?.textContent).toBe('Footnote text');
  });

  it('strips legacy QbitAI escaped wx_img share thumbnail and zero-sized hidden share containers', async () => {
    const doc = await buildArticleDocument(
      article({
        title: '国产AI用代码重建了整个卢浮宫',
        fullContent: `
          <div id="readability-page-1" class="page">
            <p>&lt; img id="wx_img" src="https://www.qbitai.com/wp-content/uploads/imgs/qbitai-logo-1.png" width="400" height="400"&gt;</p>
            <div class="wx_img" style="width: 0; height: 0; overflow: hidden; font-size: 0; line-height: 0px;">
              <img src="https://www.qbitai.com/wp-content/uploads/imgs/wechat-share.png" width="400" height="400" />
            </div>
            <p>正文第一段内容。</p>
            <p><img src="https://i.qbitai.com/wp-content/uploads/2026/12/demo.webp" alt="演示图" /></p>
          </div>
        `,
      })
    );

    expect(doc).not.toBeNull();
    const parsed = new DOMParser().parseFromString(doc!.canonicalHtml, 'text/html');
    const imgs = Array.from(parsed.querySelectorAll('img')).map(img => img.getAttribute('src'));
    expect(imgs).toEqual(['https://i.qbitai.com/wp-content/uploads/2026/12/demo.webp']);
    expect(parsed.body.textContent).not.toContain('wx_img');
    expect(parsed.body.textContent).toContain('正文第一段内容。');
    expect(Array.from(parsed.querySelectorAll('p')).some(p => p.textContent?.trim() === '' && !p.querySelector('img'))).toBe(false);
  });

  it('unwraps jintiankansha WeChat proxy images, adds no-referrer, and removes 1px tracking pixels', async () => {
    const doc = await buildArticleDocument(
      article({
        title: '开源社区反击Anthropic',
        link: 'http://weixin.sogou.com/weixin?type=2&query=test',
        content: `
          <div class="rich_media_content" id="js_content">
            <p><img class="rich_pages wxw-img" src="http://img2.jintiankansha.me/get?src=http://mmbiz.qpic.cn/sz_mmbiz_png/abc/640?wx_fmt=png&amp;from=appmsg" /></p>
            <p>正文内容。</p>
            <img alt="" height="1px" width="1px" src="http://www.jintiankansha.me/rss_static/114115/ECybEB84xe" style="width: 1px; height: 1px; display: none;" />
          </div>
        `,
      })
    );

    expect(doc).not.toBeNull();
    const parsed = new DOMParser().parseFromString(doc!.canonicalHtml, 'text/html');
    const imgs = Array.from(parsed.querySelectorAll('img'));
    expect(imgs).toHaveLength(1);
    expect(imgs[0].getAttribute('src')).toBe('https://mmbiz.qpic.cn/sz_mmbiz_png/abc/640?wx_fmt=png&from=appmsg');
    expect(imgs[0].getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it('unwraps wechat2rss img-proxy images and normalizes video poster URLs', async () => {
    const doc = await buildArticleDocument(
      article({
        title: '智谱发布新模型',
        link: 'https://wechat2rss.bestblogs.dev/feed/123',
        content: `
          <p><img src="https://wechat2rss.bestblogs.dev/img-proxy/?k=f5a9bcb2&amp;u=https%3A%2F%2Fmmbiz.qpic.cn%2Fsz_mmbiz_jpg%2Fabc%2F0%3Fwx_fmt%3Djpeg" /></p>
          <video controls poster="http://img2.jintiankansha.me/get?src=http://mmbiz.qpic.cn/sz_mmbiz_jpg/poster/640?wx_fmt=jpeg&amp;from=appmsg"></video>
        `,
      })
    );

    expect(doc).not.toBeNull();
    const parsed = new DOMParser().parseFromString(doc!.canonicalHtml, 'text/html');
    const img = parsed.querySelector('img');
    const video = parsed.querySelector('video');
    expect(img?.getAttribute('src')).toBe('https://mmbiz.qpic.cn/sz_mmbiz_jpg/abc/0?wx_fmt=jpeg');
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(video?.getAttribute('poster')).toBe('https://mmbiz.qpic.cn/sz_mmbiz_jpg/poster/640?wx_fmt=jpeg&from=appmsg');
  });
});
