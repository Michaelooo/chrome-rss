import type { Feed, Folder } from '@/types';

export interface OpmlFeedEntry {
  title: string;
  xmlUrl: string;
  htmlUrl?: string;
  category?: string;
}

/**
 * OPML 里的一个分组节点。
 *
 * OPML 的 <outline> 允许任意嵌套，同一个分组下既可以直接挂 feed，
 * 也可以再挂子分组，因此这里两者都要保留，不能只留其中一个。
 */
export interface OpmlFolder {
  name: string;
  feeds: OpmlFeedEntry[];
  children: OpmlFolder[];
}

export interface OpmlParseResult {
  /** 顶层分组（可能包含多层子分组） */
  rootFolders: OpmlFolder[];
  /** 直接挂在 body 下的 feed，不属于任何分组 */
  rootFeeds: OpmlFeedEntry[];
  /**
   * 兼容字段：所有层级的 feed 按「其所在的顶层分组」摊平。
   * 旧调用方只认 folders[].feeds，保留它以免破坏既有逻辑。
   */
  folders: OpmlFolder[];
}

const attributeNames = {
  xmlUrl: ['xmlUrl', 'xmlurl', 'xmlURL'],
  htmlUrl: ['htmlUrl', 'htmlurl', 'htmlURL'],
  text: ['text', 'title'],
  category: ['category'],
};

const getAttribute = (element: Element, names: string[]): string | undefined => {
  for (const name of names) {
    const value = element.getAttribute(name);
    if (value) {
      return value.trim();
    }
  }
  return undefined;
};

function toFeedEntry(element: Element, xmlUrl: string): OpmlFeedEntry {
  const text = getAttribute(element, attributeNames.text) || '';
  return {
    title: text || xmlUrl,
    xmlUrl,
    htmlUrl: getAttribute(element, attributeNames.htmlUrl),
    category: getAttribute(element, attributeNames.category),
  };
}

function outlineChildren(element: Element): Element[] {
  return Array.from(element.children).filter(el => el.tagName.toLowerCase() === 'outline');
}

/** 无名分组的子文件夹和订阅源一起上提。 */
function parseOutlineNode(element: Element): {
  folders: OpmlFolder[];
  promotedFeeds: OpmlFeedEntry[];
} {
  const xmlUrl = getAttribute(element, attributeNames.xmlUrl);

  // 本身就是 feed：直接交给调用方
  if (xmlUrl) {
    return { folders: [], promotedFeeds: [toFeedEntry(element, xmlUrl)] };
  }

  const name = getAttribute(element, attributeNames.text) || '';
  const children: OpmlFolder[] = [];
  const promotedFeeds: OpmlFeedEntry[] = [];

  for (const child of outlineChildren(element)) {
    const result = parseOutlineNode(child);
    children.push(...result.folders);
    // feed 与「被上提的 feed」都归到当前层级
    promotedFeeds.push(...result.promotedFeeds);
  }

  // 无名的节点不构成文件夹，把内容上提给调用方
  if (!name) {
    return { folders: children, promotedFeeds };
  }

  // 有名但既无 feed 也无子分组：空文件夹，跳过
  if (promotedFeeds.length === 0 && children.length === 0) {
    return { folders: [], promotedFeeds: [] };
  }

  return {
    folders: [{ name, feeds: promotedFeeds, children }],
    promotedFeeds: [],
  };
}

/**
 * 解析 OPML，完整保留任意深度的分组层级。
 *
 * 旧实现只支持「一层文件夹 + 直属 feed」，遇到嵌套分组会把整棵子树丢弃，
 * 导致导入别人分享的多级 OPML 时丢数据。这里改为递归处理。
 */
export function parseOpmlWithStructure(opmlString: string): OpmlParseResult {
  if (typeof DOMParser === 'undefined') {
    throw new Error('无法解析 OPML：当前环境缺少 DOMParser。');
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(opmlString, 'text/xml');

  const parserError = doc.querySelector('parsererror');
  if (parserError) {
    throw new Error('OPML 文件解析失败，请确认文件格式是否正确。');
  }

  const rootFolders: OpmlFolder[] = [];
  const rootFeeds: OpmlFeedEntry[] = [];

  const body = doc.querySelector('body');
  if (!body) return { rootFolders, rootFeeds, folders: [] };

  for (const outline of outlineChildren(body)) {
    const result = parseOutlineNode(outline);
    rootFolders.push(...result.folders);
    rootFeeds.push(...result.promotedFeeds);
  }

  return { rootFolders, rootFeeds, folders: rootFolders };
}

const escapeAttribute = (value: string | undefined): string => {
  if (!value) return '';
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
};

function formatFeedOutline(feed: Feed, indentLevel: number): string {
  const text = escapeAttribute(feed.customTitle || feed.title || feed.url);
  const xmlUrl = escapeAttribute(feed.url);
  const htmlUrl = escapeAttribute(feed.link);
  const description = escapeAttribute(feed.description);

  const attributes = [
    'type="rss"',
    `text="${text}"`,
    `title="${text}"`,
    `xmlUrl="${xmlUrl}"`,
  ];

  if (htmlUrl) attributes.push(`htmlUrl="${htmlUrl}"`);
  if (description) attributes.push(`description="${description}"`);

  const pad = '  '.repeat(indentLevel);
  return `${pad}<outline ${attributes.join(' ')} />`;
}

/** 按 sortOrder 排（缺失时回退 createdAt），保证导出顺序稳定 */
function sortFeeds(feeds: Feed[]): Feed[] {
  return [...feeds].sort((a, b) => (a.sortOrder ?? a.createdAt) - (b.sortOrder ?? b.createdAt));
}

/**
 * 生成 OPML，按 parentId 递归还原分组层级。
 *
 * 边界处理：
 * - 父级不存在的孤儿文件夹上提到顶层，不静默丢弃
 * - 环形引用（A 的父是 B、B 的父是 A）不会无限递归
 */
export function generateOpml(feeds: Feed[], folders: Folder[]): string {
  const dateString = new Date().toUTCString();

  const folderById = new Map(folders.map(f => [f.id, f]));
  const feedsByFolder = new Map<string, Feed[]>();
  const rootFeeds: Feed[] = [];
  for (const item of feeds) {
    if (item.folderId && folderById.has(item.folderId)) {
      const list = feedsByFolder.get(item.folderId);
      if (list) list.push(item);
      else feedsByFolder.set(item.folderId, [item]);
    } else {
      rootFeeds.push(item);
    }
  }

  // 把每个文件夹挂到它的父级下；父级缺失或成环时视为顶层
  const childFolders = new Map<string | 'root', Folder[]>();
  for (const item of folders) {
    const parentExists = item.parentId ? folderById.has(item.parentId) : false;
    const key: string | 'root' = parentExists ? item.parentId! : 'root';
    const list = childFolders.get(key);
    if (list) list.push(item);
    else childFolders.set(key, [item]);
  }

  const visited = new Set<string>();

  /** 递归渲染一个文件夹节点，返回该节点对应的行；无内容时返回空数组 */
  const renderFolder = (item: Folder, depth: number): string[] => {
    // 成环保护：同一文件夹在一次导出里只渲染一次
    if (visited.has(item.id)) return [];
    visited.add(item.id);

    const pad = '  '.repeat(depth);
    const inner: string[] = [];

    for (const feed of sortFeeds(feedsByFolder.get(item.id) ?? [])) {
      inner.push(formatFeedOutline(feed, depth + 1));
    }

    const nested = [...(childFolders.get(item.id) ?? [])].sort(
      (a, b) => (a.order ?? 0) - (b.order ?? 0)
    );
    for (const child of nested) {
      inner.push(...renderFolder(child, depth + 1));
    }

    // 自己没 feed、后代也都没内容的分组不必输出
    if (inner.length === 0) return [];

    return [
      `${pad}<outline text="${escapeAttribute(item.name)}">`,
      ...inner,
      `${pad}</outline>`,
    ];
  };

  const topFolders = [...(childFolders.get('root') ?? [])].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0)
  );

  const lines: string[] = [];
  for (const item of topFolders) {
    lines.push(...renderFolder(item, 2));
  }

  // 没有根节点的循环引用也要导出，renderFolder 内部按 id 去重。
  for (const folder of folders) {
    if (!visited.has(folder.id)) lines.push(...renderFolder(folder, 2));
  }

  for (const feed of sortFeeds(rootFeeds)) {
    lines.push(formatFeedOutline(feed, 2));
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head>
    <title>RSS Reader Subscriptions</title>
    <dateCreated>${dateString}</dateCreated>
    <dateModified>${dateString}</dateModified>
  </head>
  <body>
${lines.join('\n')}
  </body>
</opml>
`;
}
