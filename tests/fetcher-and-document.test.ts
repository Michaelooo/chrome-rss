// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseOpmlWithStructure } from '../src/lib/opml';
import { addFeed, db, updateSettings } from '../src/lib/storage/db';
import { FeedFetcher } from '../src/lib/fetcher/feed-fetcher';
import {
  fetchFullContent,
  isAutoFullContentBlockedUrl,
  shouldAcceptAutoFullContent,
} from '../src/lib/fetcher/full-content-fetcher';
import {
  getOrBuildArticleDocument,
  invalidateArticleDocumentCache,
} from '../src/lib/content/article-document';
import type { Article } from '../src/types';

const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  await Promise.all([
    db.feeds.clear(),
    db.articles.clear(),
    db.articleDocuments.clear(),
    db.settings.clear(),
  ]);
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => db.delete());

describe('FeedFetcher 304 conditional GET and retention anti-reimport', () => {
  it('stores ETag/Last-Modified and skips parsing on 304 Not Modified', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockResolvedValueOnce(
      new Response(
        '<rss><channel><title>Fast Feed</title><item><title>One</title><guid>1</guid></item></channel></rss>',
        {
          status: 200,
          headers: {
            ETag: '"v1"',
            'Last-Modified': 'Wed, 09 Dec 2026 00:00:00 GMT',
          },
        }
      )
    );

    const fetcher = new FeedFetcher();
    const feedId = await addFeed({
      url: 'https://fast.example/rss',
      title: 'Fast Feed',
      updateInterval: 30,
      lastFetchTime: 0,
      lastFetchStatus: 'pending',
      unreadCount: 0,
    });
    const feed1 = (await db.feeds.get(feedId))!;
    const res1 = await fetcher.updateFeedArticles(feed1);
    expect(res1.success).toBe(true);
    expect(res1.newArticlesCount).toBe(1);

    const updated = (await db.feeds.get(feedId))!;
    expect(updated.etag).toBe('"v1"');
    expect(updated.lastModified).toBe('Wed, 09 Dec 2026 00:00:00 GMT');

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    const res2 = await fetcher.updateFeedArticles(updated);
    expect(res2.success).toBe(true);
    expect(res2.newArticlesCount).toBe(0);
    const secondCallHeaders = new Headers((fetchMock.mock.calls[1][1] as RequestInit)?.headers);
    expect(secondCallHeaders.get('If-None-Match')).toBe('"v1"');
    expect(secondCallHeaders.get('If-Modified-Since')).toBe('Wed, 09 Dec 2026 00:00:00 GMT');
  });

  it('skips expired old articles on incremental refresh to avoid re-importing pruned items', async () => {
    await updateSettings({ articleRetentionDays: 30 });
    const oldDate = new Date(Date.now() - 90 * DAY_MS).toUTCString();
    const freshDate = new Date(Date.now() - 1000).toUTCString();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        `<rss><channel><title>Slow Blog</title>
          <item><title>Ancient</title><guid>old-1</guid><pubDate>${oldDate}</pubDate></item>
          <item><title>Recent</title><guid>new-1</guid><pubDate>${freshDate}</pubDate></item>
        </channel></rss>`
      )
    );

    const fetcher = new FeedFetcher();
    const feedId = await addFeed({
      url: 'https://slow.example/rss',
      title: 'Slow Blog',
      updateInterval: 30,
      lastFetchTime: Date.now() - 3600_000,
      lastFetchStatus: 'success',
      unreadCount: 0,
    });
    const feed = (await db.feeds.get(feedId))!;
    const res = await fetcher.updateFeedArticles(feed);
    expect(res.success).toBe(true);
    expect(res.newArticlesCount).toBe(1);
    const stored = await db.articles.where('feedId').equals(feedId).toArray();
    expect(stored.map(a => a.guid)).toEqual(['new-1']);
  });
});

describe('ArticleDocument LRU and IndexedDB reuse cache', () => {
  it('reuses stored ArticleDocument without rebuilding when content is unchanged and rebuilds when fullContent arrives', async () => {
    const baseArticle: Article = {
      id: 'doc-1',
      feedId: 'feed-1',
      title: 'Cached Article',
      link: 'https://example.com/cached',
      content: '<p>Initial body paragraph.</p>',
      pubDate: Date.now(),
      guid: 'doc-1',
      isRead: false,
      isStarred: false,
      createdAt: Date.now(),
    };

    const first = await getOrBuildArticleDocument(baseArticle);
    expect(first).not.toBeNull();
    expect(first!.rawSignature).toBeTruthy();

    // Clear memory LRU to test IndexedDB reuse path
    invalidateArticleDocumentCache(baseArticle.id);
    const reused = await getOrBuildArticleDocument(baseArticle);
    expect(reused?.contentHash).toBe(first?.contentHash);
    expect(reused?.createdAt).toBe(first?.createdAt);

    // Updating fullContent changes signature and rebuilds
    const expanded = await getOrBuildArticleDocument({
      ...baseArticle,
      fullContent: '<p>Initial body paragraph.</p><p>Much longer full text!</p>',
    });
    expect(expanded?.source).toBe('fullContent');
    expect(expanded?.contentHash).not.toBe(first?.contentHash);
  });
});

describe('HelloGitHub periodical full-content extraction', () => {
  it('extracts structured categories, project headings, horizontal metadata, and preserved !gif images', async () => {
    const nextData = {
      props: {
        pageProps: {
          volume: {
            current_num: 128,
            data: [
              {
                category_name: 'Python 项目',
                items: [
                  {
                    name: 'auto-ontology',
                    full_name: 'NVIDIA/auto-ontology',
                    description: '帮 AI 看懂业务数据的框架。\n支持多种数据引擎。',
                    github_url: 'https://github.com/NVIDIA/auto-ontology',
                    stars: 16000,
                    forks: 1400,
                    image_path: '/i/sample.gif',
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const htmlFixture = `<!doctype html>
      <html>
        <body>
          <div>
            <img src="https://img.hellogithub.com/i/sample.gif!gif" alt="auto-ontology" />
          </div>
          <script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script>
        </body>
      </html>`;

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(htmlFixture, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    );

    const extracted = await fetchFullContent('https://hellogithub.com/periodical/volume/128');
    const doc = new DOMParser().parseFromString(extracted, 'text/html');

    expect(doc.querySelector('[data-hg-volume="128"]')).toBeTruthy();
    expect(doc.querySelector('h2')?.textContent).toBe('Python 项目');
    const h3 = doc.querySelector('h3');
    expect(h3?.textContent).toContain('1、');
    expect(h3?.querySelector('a')?.getAttribute('href')).toBe('https://github.com/NVIDIA/auto-ontology');

    const metaRow = doc.querySelector('p.article-meta-row');
    expect(metaRow).toBeTruthy();
    expect(metaRow?.textContent).toContain('Star 1.6w');
    expect(metaRow?.textContent).toContain('Fork 1.4k');
    expect(metaRow?.querySelector('a')?.getAttribute('href')).toBe(
      'https://hellogithub.com/repository/NVIDIA/auto-ontology'
    );
    // Star/Fork must NOT be stacked as separate <p> tags
    const paragraphs = Array.from(doc.querySelectorAll('p')).map(p => p.textContent?.trim());
    expect(paragraphs.filter(t => t === 'Star 1.6w')).toHaveLength(0);
    expect(doc.querySelector('figure img')?.getAttribute('src')).toBe(
      'https://img.hellogithub.com/i/sample.gif!gif'
    );

    // Ensure ArticleDocument sanitizer preserves the structured markup & metadata row
    const built = await getOrBuildArticleDocument({
      id: 'hg-128',
      feedId: 'feed-hg',
      title: 'HelloGitHub 第 128 期',
      link: 'https://hellogithub.com/periodical/volume/128',
      fullContent: extracted,
      pubDate: Date.now(),
      guid: 'hg-128',
      isRead: false,
      isStarred: false,
      createdAt: Date.now(),
    });
    expect(built?.canonicalHtml).toContain('data-hg-volume="128"');
    expect(built?.canonicalHtml).toContain('class="article-meta-row"');
    expect(built?.canonicalHtml).toMatch(/<h2\b/);
    expect(built?.canonicalHtml).toMatch(/<h3\b/);
  });

  it('falls back to Readability when __NEXT_DATA__ is absent', async () => {
    const fallbackHtml = `<!doctype html>
      <html>
        <body>
          <article>
            <h1>Fallback Article</h1>
            <p>This is a standard readable article body with enough content for Readability to extract cleanly.</p>
          </article>
        </body>
      </html>`;

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(fallbackHtml, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    );

    const extracted = await fetchFullContent('https://hellogithub.com/periodical/volume/999');
    expect(extracted).toContain('Fallback Article');
    expect(extracted).not.toContain('data-hg-volume');
  });

  it('strips zero-sized hidden WeChat share containers (e.g. QbitAI wx_img) before Readability extraction', async () => {
    const qbitaiFixture = `<!doctype html>
      <html>
        <body>
          <div class="main">
            <div class="content">
              <div class="wx_img" style="width: 0; height: 0; overflow: hidden; font-size: 0; line-height: 0px;">
                < img id="wx_img" src="https://www.qbitai.com/wp-content/uploads/imgs/qbitai-logo-1.png" width="400" height="400">
              </div>
              <div class="article">
                <h1>国产AI用代码重建了整个卢浮宫</h1>
                <p>正文第一段，包含足够长的文字以确保 Readability 正常提取文章主体内容并保留正文图片。</p>
                <p><img src="https://i.qbitai.com/wp-content/uploads/2026/12/real-content.webp" alt="Real" /></p>
                <p>正文第二段，继续补充更多技术细节，说明模型生成效果和渲染流程。</p>
              </div>
            </div>
          </div>
        </body>
      </html>`;

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(qbitaiFixture, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    );

    const extracted = await fetchFullContent('https://www.qbitai.com/2026/12/517454.html');
    expect(extracted).not.toContain('qbitai-logo-1.png');
    expect(extracted).not.toContain('wx_img');
    expect(extracted).toContain('https://i.qbitai.com/wp-content/uploads/2026/12/real-content.webp');
    expect(extracted).toContain('正文第一段');
  });

  it('blocks auto full-content fetch for Sogou, aggregator redirect, and GitHub release tag URLs', () => {
    expect(isAutoFullContentBlockedUrl('http://weixin.sogou.com/weixin?type=2&query=test')).toBe(true);
    expect(isAutoFullContentBlockedUrl('https://plink.anyfeeder.com/weixin/almosthuman2014')).toBe(true);
    expect(isAutoFullContentBlockedUrl('https://wechat2rss.bestblogs.dev/feed/123')).toBe(true);
    expect(isAutoFullContentBlockedUrl('https://github.com/Michaelooo/chrome-rss/releases/tag/v1.3.0')).toBe(true);
    expect(isAutoFullContentBlockedUrl('')).toBe(true);
    expect(isAutoFullContentBlockedUrl('https://sspai.com/post/121117')).toBe(false);
    expect(isAutoFullContentBlockedUrl('https://www.qbitai.com/2026/12/517454.html')).toBe(false);
  });

  it('fetches anonymously, strips dialog/hidden noise, and extracts GitHub release markdown-body', async () => {
    const githubFixture = `<!doctype html>
      <html>
        <body>
          <details-dialog>
            <p>This will delete the information for the release Chrome RSS Reader 1.3.0.</p>
          </details-dialog>
          <dialog open><p>Hidden confirmation modal content</p></dialog>
          <div hidden><p>Secret hidden boilerplate</p></div>
          <main>
            <div data-test-selector="body-content">
              <div class="markdown-body">
                <h2>What's Changed</h2>
                <p>IndexedDB upgraded to v10 with sparse indexes and faster feed refresh.</p>
              </div>
            </div>
          </main>
        </body>
      </html>`;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(githubFixture, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    );

    const extracted = await fetchFullContent('https://github.com/Michaelooo/chrome-rss/releases/tag/v1.3.0');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://github.com/Michaelooo/chrome-rss/releases/tag/v1.3.0',
      expect.objectContaining({
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      })
    );
    expect(extracted).toContain('IndexedDB upgraded to v10');
    expect(extracted).not.toContain('This will delete the information');
    expect(extracted).not.toContain('Hidden confirmation modal');
    expect(extracted).not.toContain('Secret hidden boilerplate');
  });

  it('protects against auto full-content degradation using truncation and text overlap checks', () => {
    const richRss =
      '<p>性能引擎全面升级 IndexedDB 升级至 v10，新增稀疏 starredAt 与复合索引，彻底消除 store 与存储占用统计瓶颈，同时优化首屏加载与虚拟列表滚动帧率。</p>' +
      '<p>此外还完善了 AI 服务商配置与故障回退策略，确保摘要与翻译在弱网环境下依然稳定可用。' +
      '本次版本累计优化了十余个核心读写路径，大幅降低大规模订阅源场景下的内存抖动与垃圾回收耗时。</p>';

    // 1. Severe truncation (GitHub delete dialog) -> reject
    expect(
      shouldAcceptAutoFullContent(
        richRss,
        '<p>This will delete the information for the release Chrome RSS Reader 1.3.0.</p>'
      )
    ).toBe(false);

    // 2. Long unrelated nav/header garbage -> reject
    const longNavNoise =
      'Skip to content Navigation Menu Platform GitHub Repository hosting code review and collaboration Copilot AI coding agent for tasks projects and pull requests '.repeat(6);
    expect(shouldAcceptAutoFullContent(richRss, `<p>${longNavNoise}</p>`)).toBe(false);

    // 3. Login wall -> reject
    expect(
      shouldAcceptAutoFullContent(
        richRss,
        `<p>${'Please sign in to your account to continue reading this member-only article and manage your settings. '.repeat(4)}</p>`
      )
    ).toBe(false);

    // 4. RSS excerpt expanded into full article -> accept
    const excerpt =
      '<p>性能引擎全面升级 IndexedDB 升级至 v10，新增稀疏 starredAt 与复合索引，彻底消除 store 与存储占用统计瓶颈。</p>';
    const fullArticle = `${excerpt}<p>下文详细拆解了迁移脚本、查询计划与实测基准数据，并给出了常见排查建议与回滚步骤。</p>`;
    expect(shouldAcceptAutoFullContent(excerpt, fullArticle)).toBe(true);

    // 5. Slightly shorter ad-cleaned full article with high overlap -> accept
    const rssWithAd = `${richRss}<p>欢迎关注我们的公众号并在文末点赞转发，商务合作请发送邮件至 ads@example.com 获取报价方案。</p>`;
    expect(shouldAcceptAutoFullContent(rssWithAd, richRss)).toBe(true);

    // 6. Very short RSS stub expanded to real content -> accept
    expect(shouldAcceptAutoFullContent('<p>点击查看全文</p>', fullArticle)).toBe(true);
  });
});

describe('Built-in OPML subscription presets', () => {
  it('replaces broken jiqizhixin RSS in default-subscriptions.opml and parses author-subscriptions.opml cleanly', () => {
    const defaultOpml = readFileSync(resolve(process.cwd(), 'public/default-subscriptions.opml'), 'utf8');
    const defaultParsed = parseOpmlWithStructure(defaultOpml);
    const defaultUrls = defaultParsed.folders.flatMap(f => f.feeds.map(feed => feed.xmlUrl));
    expect(defaultUrls).toContain('https://plink.anyfeeder.com/weixin/almosthuman2014');
    expect(defaultUrls).not.toContain('https://www.jiqizhixin.com/rss');

    const authorOpml = readFileSync(resolve(process.cwd(), 'public/author-subscriptions.opml'), 'utf8');
    const authorParsed = parseOpmlWithStructure(authorOpml);
    expect(authorParsed.folders.map(f => f.name)).toEqual([
      'AI 资讯',
      '前端技术',
      '技术团队/大厂',
      '个人博客',
      '综合技术/社区',
      '潜水的老登',
    ]);
    const totalAuthorFeeds =
      authorParsed.rootFeeds.length +
      authorParsed.folders.reduce((sum, folder) => sum + folder.feeds.length, 0);
    expect(totalAuthorFeeds).toBe(38);
  });
});
