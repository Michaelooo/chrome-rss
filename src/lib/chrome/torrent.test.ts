import { describe, expect, it } from 'vitest';
import type { Article } from '@/types';
import { collectMagnets, collectTorrents, formatFileSize, sanitizeTorrentFilename } from './torrent';

function article(overrides: Partial<Article> = {}): Article {
  return {
    id: 'a1',
    feedId: 'f1',
    title: '[Group] Show - 01 [1080p]',
    link: 'https://nyaa.example/view/1',
    pubDate: Date.UTC(2026, 11, 1),
    guid: 'a1',
    isRead: false,
    isStarred: false,
    createdAt: Date.UTC(2026, 11, 1),
    ...overrides,
  };
}

describe('collectTorrents', () => {
  it('优先返回 type 为 application/x-bittorrent 的 enclosure', () => {
    const result = collectTorrents(
      article({
        enclosures: [
          { url: 'https://nyaa.example/download/1', type: 'application/x-bittorrent', title: 'Show 01' },
          { url: 'https://nyaa.example/download/2.torrent' },
        ],
      })
    );

    expect(result.map(item => item.url)).toEqual([
      'https://nyaa.example/download/1',
      'https://nyaa.example/download/2.torrent',
    ]);
  });

  it('从正文 HTML 的 .torrent 链接中补全历史文章附件', () => {
    const result = collectTorrents(
      article({
        description: '<p><a href="/download/42.torrent">下载</a></p>',
      })
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      url: 'https://nyaa.example/download/42.torrent',
      type: 'application/x-bittorrent',
    });
  });

  it('正文中的纯文本 .torrent 链接也能识别', () => {
    const result = collectTorrents(
      article({ content: '文件：https://mirror.example/files/42.torrent?token=abc' })
    );

    expect(result.map(item => item.url)).toEqual([
      'https://mirror.example/files/42.torrent?token=abc',
    ]);
  });

  it('文章 link 本身就是 .torrent 时回退为附件', () => {
    const result = collectTorrents(article({ link: 'https://nyaa.example/download/7.torrent' }));
    expect(result).toHaveLength(1);
    expect(result[0].url).toBe('https://nyaa.example/download/7.torrent');
  });

  it('从 Nyaa 文章页地址推断种子下载地址', () => {
    const result = collectTorrents(article({ link: 'https://nyaa.si/view/123456' }));
    expect(result.map(item => item.url)).toEqual(['https://nyaa.si/download/123456.torrent']);
  });

  it('从蜜柑计划文章页地址推断种子下载地址', () => {
    const hash = 'c4befcc00f9e864632f037cfda626207e4559b5b';
    const result = collectTorrents(
      article({
        link: `https://mikan.sakiko.de/Home/Episode/${hash}`,
        pubDate: Date.UTC(2026, 11, 13, 12),
      })
    );
    expect(result.map(item => item.url)).toEqual([
      `https://mikan.sakiko.de/Download/20261213/${hash}.torrent`,
    ]);
  });

  it('去重并忽略磁力链接', () => {
    const result = collectTorrents(
      article({
        enclosures: [
          { url: 'magnet:?xt=urn:btih:abc', type: 'application/x-bittorrent' },
          { url: 'https://nyaa.example/download/1.torrent' },
        ],
        description: '<a href="https://nyaa.example/download/1.torrent">再下载</a>',
      })
    );

    expect(result).toHaveLength(1);
    expect(result[0].url).toBe('https://nyaa.example/download/1.torrent');
  });
});

describe('collectMagnets', () => {
  it('合并已存磁力链接并从正文补扫', () => {
    const result = collectMagnets(
      article({
        magnets: ['magnet:?xt=urn:btih:aaaaaaaa'],
        description: '<a href="magnet:?xt=urn:btih:bbbbbbbb">磁力</a>',
      })
    );

    expect(result).toEqual([
      'magnet:?xt=urn:btih:aaaaaaaa',
      'magnet:?xt=urn:btih:bbbbbbbb',
    ]);
  });
});

describe('文件名与大小格式化', () => {
  it('清理文件名中的非法字符', () => {
    expect(sanitizeTorrentFilename('Show 01 / 1080p: A?')).toBe('Show 01 1080p A');
  });

  it('格式化附件大小', () => {
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(undefined)).toBeUndefined();
  });
});
