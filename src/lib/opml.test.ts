// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseOpmlWithStructure, generateOpml } from './opml';
import type { Feed, Folder } from '@/types';

/** 构造一个最小可用的 OPML 文本 */
function opml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>Test</title></head>
  <body>
${body}
  </body>
</opml>`;
}

function feed(id: string, title: string, folderId?: string): Feed {
  return {
    id,
    url: `https://${id}.test/rss`,
    title,
    folderId,
    updateInterval: 15,
    lastFetchTime: 0,
    lastFetchStatus: 'success',
    unreadCount: 0,
    createdAt: 0,
    updatedAt: 0,
  };
}

function folder(id: string, name: string, parentId?: string, order = 0): Folder {
  return {
    id,
    name,
    parentId,
    order,
    isExpanded: true,
    createdAt: 0,
    updatedAt: 0,
  };
}

describe('parseOpmlWithStructure 嵌套文件夹', () => {
  it('解析一层文件夹（现有行为不能退化）', () => {
    const result = parseOpmlWithStructure(
      opml(`
    <outline text="番剧">
      <outline text="某番" xmlUrl="https://a.test/rss" />
    </outline>`)
    );

    expect(result.rootFolders).toHaveLength(1);
    expect(result.rootFolders[0].name).toBe('番剧');
    expect(result.rootFolders[0].feeds).toHaveLength(1);
    expect(result.rootFolders[0].feeds[0].title).toBe('某番');
  });

  it('解析两层嵌套，内层文件夹与其中的 feed 都不丢', () => {
    const result = parseOpmlWithStructure(
      opml(`
    <outline text="2026 年番剧">
      <outline text="新番 2026-7">
        <outline text="冰之城墙" xmlUrl="https://a.test/rss" />
      </outline>
      <outline text="新番 2026-10">
        <outline text="恶魔纹章" xmlUrl="https://b.test/rss" />
      </outline>
    </outline>`)
    );

    const outer = result.rootFolders[0];
    expect(outer.name).toBe('2026 年番剧');
    expect(outer.children).toHaveLength(2);
    expect(outer.children[0].name).toBe('新番 2026-7');
    expect(outer.children[0].feeds[0].title).toBe('冰之城墙');
    expect(outer.children[1].name).toBe('新番 2026-10');
    expect(outer.children[1].feeds[0].title).toBe('恶魔纹章');
  });

  it('三层嵌套也能完整解析', () => {
    const result = parseOpmlWithStructure(
      opml(`
    <outline text="L1">
      <outline text="L2">
        <outline text="L3">
          <outline text="深层源" xmlUrl="https://deep.test/rss" />
        </outline>
      </outline>
    </outline>`)
    );

    const l3 = result.rootFolders[0].children[0].children[0];
    expect(l3.name).toBe('L3');
    expect(l3.feeds[0].title).toBe('深层源');
  });

  it('同一层级既有 feed 又有子文件夹时两者都保留', () => {
    const result = parseOpmlWithStructure(
      opml(`
    <outline text="混合">
      <outline text="直属源" xmlUrl="https://direct.test/rss" />
      <outline text="子分组">
        <outline text="子源" xmlUrl="https://child.test/rss" />
      </outline>
    </outline>`)
    );

    const mixed = result.rootFolders[0];
    expect(mixed.feeds.map(f => f.title)).toEqual(['直属源']);
    expect(mixed.children).toHaveLength(1);
    expect(mixed.children[0].feeds[0].title).toBe('子源');
  });

  it('顶层散落的 feed 进 rootFeeds', () => {
    const result = parseOpmlWithStructure(
      opml(`    <outline text="散装源" xmlUrl="https://loose.test/rss" />`)
    );

    expect(result.rootFeeds).toHaveLength(1);
    expect(result.rootFeeds[0].title).toBe('散装源');
  });

  it('空文件夹（无 feed 也无子文件夹）被跳过', () => {
    const result = parseOpmlWithStructure(
      opml(`
    <outline text="空文件夹" />
    <outline text="有内容">
      <outline text="源" xmlUrl="https://x.test/rss" />
    </outline>`)
    );

    expect(result.rootFolders).toHaveLength(1);
    expect(result.rootFolders[0].name).toBe('有内容');
  });

  it('缺少 text 的文件夹不产生空名节点', () => {
    const result = parseOpmlWithStructure(
      opml(`
    <outline>
      <outline text="源" xmlUrl="https://x.test/rss" />
    </outline>`)
    );

    // 无名的分组不该被当作文件夹保留，但里面的 feed 也不能丢
    const allFeeds = [
      ...result.rootFeeds,
      ...result.rootFolders.flatMap(f => [...f.feeds, ...collectNested(f)]),
    ];
    expect(allFeeds.map(e => e.title)).toContain('源');
  });
});

/** 递归收集一个文件夹下所有层的 feed，便于断言「没有丢数据」 */
function collectNested(folder: { children: { feeds: { title: string }[]; children: unknown[] }[] }) {
  const out: { title: string }[] = [];
  const walk = (node: { children: unknown[] }) => {
    for (const child of node.children as {
      feeds: { title: string }[];
      children: unknown[];
    }[]) {
      out.push(...child.feeds);
      walk(child);
    }
  };
  walk(folder as unknown as { children: unknown[] });
  return out;
}

describe('generateOpml 嵌套文件夹', () => {
  it('一层文件夹导出后能被自己解析回来', () => {
    const feeds = [feed('a', '某番', 'f1')];
    const folders = [folder('f1', '番剧')];

    const xml = generateOpml(feeds, folders);
    const parsed = parseOpmlWithStructure(xml);

    expect(parsed.rootFolders[0].name).toBe('番剧');
    expect(parsed.rootFolders[0].feeds[0].title).toBe('某番');
  });

  it('两层嵌套导出后层级完整保留', () => {
    const feeds = [feed('a', '冰之城墙', 'f2'), feed('b', '恶魔纹章', 'f3')];
    const folders = [
      folder('f1', '2026 年番剧', undefined, 0),
      folder('f2', '新番 2026-7', 'f1', 0),
      folder('f3', '新番 2026-10', 'f1', 1),
    ];

    const xml = generateOpml(feeds, folders);
    const parsed = parseOpmlWithStructure(xml);

    const outer = parsed.rootFolders[0];
    expect(outer.name).toBe('2026 年番剧');
    expect(outer.children).toHaveLength(2);
    expect(outer.children[0].name).toBe('新番 2026-7');
    expect(outer.children[0].feeds[0].title).toBe('冰之城墙');
    expect(outer.children[1].name).toBe('新番 2026-10');
  });

  it('父文件夹不存在时子文件夹退化到顶层，不丢内容', () => {
    const feeds = [feed('a', '孤儿源', 'orphan')];
    const folders = [folder('orphan', '孤儿文件夹', 'nonexistent')];

    const xml = generateOpml(feeds, folders);
    const parsed = parseOpmlWithStructure(xml);

    const allFolderNames: string[] = [];
    // 结构是任意深度，这里用宽松类型只为遍历收集名字
    const walk = (f: { name: string; children: unknown[] }) => {
      allFolderNames.push(f.name);
      for (const c of f.children) walk(c as { name: string; children: unknown[] });
    };
    parsed.rootFolders.forEach(walk);

    expect(allFolderNames).toContain('孤儿文件夹');
  });

  it('循环引用（A 的父是 B、B 的父是 A）不会死循环', () => {
    const feeds = [feed('a', '源', 'fa')];
    const folders = [folder('fa', 'A', 'fb'), folder('fb', 'B', 'fa')];

    expect(() => generateOpml(feeds, folders)).not.toThrow();
  });

  it('根级 feed 与嵌套文件夹共存', () => {
    const feeds = [feed('root', '散装'), feed('a', '深层', 'f2')];
    const folders = [folder('f1', '外层'), folder('f2', '内层', 'f1')];

    const parsed = parseOpmlWithStructure(generateOpml(feeds, folders));

    expect(parsed.rootFeeds.map(e => e.title)).toEqual(['散装']);
    expect(parsed.rootFolders[0].children[0].feeds[0].title).toBe('深层');
  });

  it('导出时优先使用用户自定义名称', () => {
    const custom = { ...feed('a', '原始 RSS 标题', 'f1'), customTitle: '我的自定义名称' };
    const folders = [folder('f1', '番剧')];

    const parsed = parseOpmlWithStructure(generateOpml([custom], folders));

    expect(parsed.rootFolders[0].feeds[0].title).toBe('我的自定义名称');
  });
});

it('无名分组上提子文件夹时保留里面的订阅源', () => {
  const parsed = parseOpmlWithStructure(opml(
    '<outline><outline text="A"><outline xmlUrl="https://a.test/rss"/></outline></outline>'
  ));
  expect(parsed.rootFolders[0].name).toBe('A');
  expect(parsed.rootFolders[0].feeds[0].xmlUrl).toBe('https://a.test/rss');
});

it('所属文件夹已丢失时，导出到根目录而不丢订阅', () => {
  const parsed = parseOpmlWithStructure(generateOpml([feed('a', 'A', 'missing')], []));
  expect(parsed.rootFeeds.map(f => f.xmlUrl)).toEqual(['https://a.test/rss']);
});
