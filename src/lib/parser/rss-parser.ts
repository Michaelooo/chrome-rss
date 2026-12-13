import type { FeedEnclosure, RSSFeed, RSSItem } from '@/types';
import { decodeHtmlEntities } from '@/lib/utils';

interface XmlNode {
  name: string;
  attributes: Record<string, string>;
  children: XmlNode[];
  parent?: XmlNode;
  innerXML: string;
  startInner: number;
}

const TOKEN_REGEX = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<[^>]+>|[^<]+/g;
const CDATA_SPLIT_REGEX = /(<!\[CDATA\[[\s\S]*?\]\]>)/g;
const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'meta', 'param', 'source', 'track', 'wbr',
]);

export class RSSParser {
  async parse(xmlString: string): Promise<RSSFeed> {
    const doc = parseXmlDocument(xmlString);

    const rssNode = findChild(doc, 'rss');
    if (rssNode) {
      return this.parseRSS(rssNode);
    }

    const atomNode = findChild(doc, 'feed');
    if (atomNode) {
      return this.parseAtom(atomNode);
    }

    const rdfNode = findChild(doc, 'rdf:rdf') || findChild(doc, 'rdf');
    if (rdfNode) {
      return this.parseRDF(rdfNode);
    }

    throw new Error('Unknown feed format');
  }

  private parseRSS(rssNode: XmlNode): RSSFeed {
    const channel = findChild(rssNode, 'channel');
    if (!channel) {
      throw new Error('Invalid RSS feed: No channel element');
    }

    const title = getTextContent(findChild(channel, 'title')) || '未命名订阅源';
    const description = getInnerHTML(findChild(channel, 'description'));
    const link = getTextContent(findChild(channel, 'link'));

    const items = findChildren(channel, 'item').map(item => this.parseRSSItem(item));

    return {
      title,
      description: description || undefined,
      link,
      items,
    };
  }

  private parseRDF(rdfNode: XmlNode): RSSFeed {
    const channel = findChild(rdfNode, 'channel');
    const title = getTextContent(findChild(channel, 'title')) || '未命名订阅源';
    const description = getInnerHTML(findChild(channel, 'description'));
    const link = getTextContent(findChild(channel, 'link'));
    const items = findChildren(rdfNode, 'item').map(item => this.parseRSSItem(item));

    return {
      title,
      description: description || undefined,
      link,
      items,
    };
  }

  private parseRSSItem(item: XmlNode): RSSItem {
    const title = getTextContent(findChild(item, 'title')) || 'Untitled';
    const link = getTextContent(findChild(item, 'link')) || item.attributes['rdf:about'] || '';

    const descriptionNode = findChild(item, 'description');
    const contentEncoded = getInnerHTML(findChild(item, 'content:encoded'));
    const contentNode = findChild(item, 'content');

    const mediaImage = extractMediaImage(item);
    let description = contentEncoded || getInnerHTML(descriptionNode);
    let content = contentEncoded || getInnerHTML(contentNode);

    if (mediaImage) {
      const figure = `<figure><img src="${escapeAttr(mediaImage)}" alt="" /></figure>`;
      if (content && !/<img\b/i.test(content)) {
        content = `${figure}${content}`;
      }
      if (description && !/<img\b/i.test(description)) {
        description = `${figure}${description}`;
      } else if (!description) {
        description = figure;
      }
    }

    const author =
      getTextContent(findChild(item, 'author')) ||
      getTextContent(findChild(item, 'dc:creator'));

    const pubDate =
      getTextContent(findChild(item, 'pubDate')) ||
      getTextContent(findChild(item, 'dc:date'));
    const guid = getTextContent(findChild(item, 'guid')) || link;

    return {
      title,
      link,
      description: description || undefined,
      content: content || undefined,
      author: author || undefined,
      pubDate,
      guid,
      ...extractAttachments(item, { link, description, content }),
    };
  }

  private parseAtom(feed: XmlNode): RSSFeed {
    const title = getTextContent(findChild(feed, 'title')) || '未命名订阅源';
    const description = getInnerHTML(findChild(feed, 'subtitle'));

    const linkNode =
      findChildren(feed, 'link').find(node => (node.attributes.rel || 'alternate') === 'alternate') ||
      findChild(feed, 'link');
    const link = linkNode?.attributes.href;

    const items = findChildren(feed, 'entry').map(entry => this.parseAtomEntry(entry));

    return {
      title,
      description: description || undefined,
      link,
      items,
    };
  }

  private parseAtomEntry(entry: XmlNode): RSSItem {
    const title = getTextContent(findChild(entry, 'title')) || 'Untitled';

    const linkNode =
      findChildren(entry, 'link').find(node => (node.attributes.rel || 'alternate') === 'alternate') ||
      findChild(entry, 'link');
    const link = linkNode?.attributes.href || '';

    const summary = getInnerHTML(findChild(entry, 'summary'));
    let content = getInnerHTML(findChild(entry, 'content')) || summary;
    let description = content || summary;

    const mediaImage = extractMediaImage(entry);
    if (mediaImage) {
      const figure = `<figure><img src="${escapeAttr(mediaImage)}" alt="" /></figure>`;
      if (content && !/<img\b/i.test(content)) {
        content = `${figure}${content}`;
      }
      if (description && !/<img\b/i.test(description)) {
        description = `${figure}${description}`;
      } else if (!description) {
        description = figure;
      }
    }

    const authorNode = findChild(entry, 'author');
    const author =
      getTextContent(findChild(authorNode, 'name')) ||
      getTextContent(authorNode);

    const published = getTextContent(findChild(entry, 'published'));
    const updated = getTextContent(findChild(entry, 'updated'));
    const pubDate = published || updated;

    const id = getTextContent(findChild(entry, 'id'));
    const guid = id || link;

    return {
      title,
      link,
      description: description || undefined,
      content: content || undefined,
      author: author || undefined,
      pubDate,
      guid,
      ...extractAttachments(entry, { link, description, content }),
    };
  }
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function extractMediaImage(item: XmlNode): string | undefined {
  const mediaCandidates = [
    ...findChildren(item, 'media:content'),
    ...findChildren(item, 'media:thumbnail'),
    ...findChildren(item, 'enclosure'),
  ];
  for (const node of mediaCandidates) {
    const url = node.attributes.url?.trim();
    if (!url || !/^https?:/i.test(url)) continue;
    const type = (node.attributes.type || '').toLowerCase();
    const medium = (node.attributes.medium || '').toLowerCase();
    if (
      node.name === 'media:thumbnail' ||
      medium === 'image' ||
      type.startsWith('image/') ||
      /\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i.test(url)
    ) {
      return url;
    }
  }
  const mediaGroup = findChild(item, 'media:group');
  if (mediaGroup) {
    return extractMediaImage(mediaGroup);
  }
  return undefined;
}

const TORRENT_MIME = 'application/x-bittorrent';
const MAGNET_PATTERN = /magnet:\?xt=urn:btih:[a-zA-Z0-9]+[^"'\s<>]*/gi;
const TORRENT_URL_PATTERN = /\.torrent(?:[?#].*)?$/i;

/** 汇总 enclosure / Atom enclosure / 正文 magnet / .torrent 链接 */
function extractAttachments(
  node: XmlNode,
  source: { link?: string; description?: string; content?: string }
): Partial<RSSItem> {
  const rawEnclosures = collectEnclosures(node);
  const enclosureMagnets = rawEnclosures.filter(enclosure =>
    enclosure.url.toLowerCase().startsWith('magnet:')
  );
  const enclosures = rawEnclosures.filter(
    enclosure => !enclosure.url.toLowerCase().startsWith('magnet:')
  );
  const infoHash = getTextContent(findChild(node, 'nyaa:infohash'))?.toLowerCase();

  if (enclosures.length === 0 && source.link && TORRENT_URL_PATTERN.test(source.link)) {
    enclosures.push({ url: source.link, type: TORRENT_MIME });
  }

  for (const htmlEnclosure of collectHtmlTorrentLinks(
    [source.description, source.content],
    source.link
  )) {
    if (!enclosures.some(enclosure => enclosure.url === htmlEnclosure.url)) {
      enclosures.push(htmlEnclosure);
    }
  }

  const magnets = collectMagnets(
    [source.description, source.content, ...enclosureMagnets.map(enclosure => enclosure.url)],
    enclosures.some(enclosure => enclosure.type === TORRENT_MIME) ? infoHash : undefined
  );

  return {
    enclosures: enclosures.length > 0 ? enclosures : undefined,
    magnets,
    seeders: toFiniteNumber(getTextContent(findChild(node, 'nyaa:seeders'))),
    leechers: toFiniteNumber(getTextContent(findChild(node, 'nyaa:leechers'))),
    category:
      getTextContent(findChild(node, 'nyaa:category')) ||
      getTextContent(findChild(node, 'category')),
    size: getTextContent(findChild(node, 'nyaa:size')),
    infoHash,
  };
}

function collectEnclosures(node: XmlNode): FeedEnclosure[] {
  const enclosures: FeedEnclosure[] = [];
  const add = (attributes: Record<string, string>, urlAttribute: 'url' | 'href') => {
    const url = attributes[urlAttribute]?.trim();
    if (!url) return;
    const enclosure: FeedEnclosure = { url };
    const type = attributes.type?.trim();
    if (type) enclosure.type = type;
    const length = toFiniteNumber(attributes.length);
    if (length !== undefined) enclosure.length = length;
    const title = attributes.title?.trim();
    if (title) enclosure.title = title;
    enclosures.push(enclosure);
  };

  for (const child of findChildren(node, 'enclosure')) {
    add(child.attributes, 'url');
  }
  for (const linkNode of findChildren(node, 'link')) {
    if (linkNode.attributes.rel !== 'enclosure') continue;
    add(linkNode.attributes, 'href');
  }
  return enclosures;
}

function collectHtmlTorrentLinks(
  htmlParts: (string | undefined)[],
  baseUrl?: string
): FeedEnclosure[] {
  const links: FeedEnclosure[] = [];
  const seen = new Set<string>();
  const hrefPattern = /href\s*=\s*["']([^"']+\.torrent(?:[^"']*)?)["']/gi;

  for (const html of htmlParts) {
    if (!html) continue;
    for (const match of html.matchAll(hrefPattern)) {
      const value = match[1].trim();
      let url = value;
      try {
        url = new URL(value, baseUrl).toString();
      } catch {
        // 保留原值
      }
      if (!/^https?:\/\/|^\/\//i.test(url)) continue;
      if (url.startsWith('//')) url = `https:${url}`;
      if (seen.has(url)) continue;
      seen.add(url);
      links.push({ url, type: TORRENT_MIME });
    }
  }
  return links;
}

function collectMagnets(htmlParts: (string | undefined)[], infoHash?: string): string[] {
  const seen = new Set<string>();
  const magnets: string[] = [];
  const add = (value: string) => {
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    magnets.push(value);
  };

  for (const html of htmlParts) {
    if (!html) continue;
    for (const match of html.matchAll(MAGNET_PATTERN)) {
      add(match[0]);
    }
  }
  if (infoHash) add(`magnet:?xt=urn:btih:${infoHash}`);
  return magnets;
}

function toFiniteNumber(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseXmlDocument(xml: string): XmlNode {
  TOKEN_REGEX.lastIndex = 0;
  const root: XmlNode = {
    name: '#document',
    attributes: {},
    children: [],
    innerXML: '',
    startInner: 0,
  };

  const stack: XmlNode[] = [root];
  let match: RegExpExecArray | null;

  while ((match = TOKEN_REGEX.exec(xml))) {
    const token = match[0];

    if (token.startsWith('<!--') || token.startsWith('<?')) {
      continue;
    }

    if (token.startsWith('</')) {
      const closingName = token.slice(2, -1).trim().toLowerCase();
      if (!closingName || stack.length <= 1) continue;

      // Find the closest matching open tag on the stack so stray unclosed HTML tags
      // like <br> or <img> never unwind enclosing <item> or <channel> nodes.
      let matchIndex = -1;
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].name === closingName) {
          matchIndex = i;
          break;
        }
      }
      if (matchIndex === -1) {
        continue;
      }

      while (stack.length > matchIndex) {
        const node = stack.pop();
        if (node) {
          node.innerXML = xml.slice(node.startInner, match.index);
        }
      }
      continue;
    }

    if (!token.startsWith('<') || token.startsWith('<![CDATA[')) {
      continue;
    }

    const selfClosing = token.endsWith('/>');
    const content = token.slice(1, token.length - (selfClosing ? 2 : 1)).trim();

    if (!content || content.startsWith('!')) {
      continue;
    }

    const spaceIndex = content.search(/\s/);
    const tagName = (spaceIndex === -1 ? content : content.slice(0, spaceIndex)).trim().toLowerCase();
    const attrString = spaceIndex === -1 ? '' : content.slice(spaceIndex + 1).trim();

    const parent = stack[stack.length - 1];
    const node: XmlNode = {
      name: tagName,
      attributes: parseAttributes(attrString),
      children: [],
      parent,
      innerXML: '',
      startInner: TOKEN_REGEX.lastIndex,
    };

    parent.children.push(node);

    // Do not push self-closing tags or void HTML tags embedded inside non-CDATA descriptions
    if (!selfClosing && !VOID_HTML_TAGS.has(tagName)) {
      stack.push(node);
    }
  }

  return root;
}

function parseAttributes(attrString: string): Record<string, string> {
  if (!attrString) {
    return {};
  }

  const attributes: Record<string, string> = {};
  const attrRegex = /([^\s=]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match: RegExpExecArray | null;

  while ((match = attrRegex.exec(attrString))) {
    const name = match[1].toLowerCase();
    const value = match[3] ?? match[4] ?? match[5] ?? '';
    attributes[name] = decodeHtmlEntities(value);
  }

  return attributes;
}

function findChild(node: XmlNode | undefined, name: string): XmlNode | undefined {
  const target = name.toLowerCase();
  return node?.children.find(child => child.name === target);
}

function findChildren(node: XmlNode | undefined, name: string): XmlNode[] {
  if (!node) return [];
  const target = name.toLowerCase();
  return node.children.filter(child => child.name === target);
}

/**
 * Unwraps CDATA sections verbatim and decodes XML entities ONLY outside CDATA,
 * preventing double-decoding of code snippets like `&lt;` inside `<![CDATA[...]]>`.
 */
function unwrapAndDecodeInnerXml(innerXml: string): string {
  if (!innerXml.includes('<![CDATA[')) {
    return decodeHtmlEntities(innerXml);
  }
  const parts = innerXml.split(CDATA_SPLIT_REGEX);
  let output = '';
  for (const part of parts) {
    if (part.startsWith('<![CDATA[') && part.endsWith(']]>')) {
      output += part.slice(9, -3);
    } else if (part) {
      output += decodeHtmlEntities(part);
    }
  }
  return output;
}

function getInnerHTML(node: XmlNode | undefined): string | undefined {
  if (!node) {
    return undefined;
  }

  const decoded = unwrapAndDecodeInnerXml(node.innerXML);
  const trimmed = decoded.trim();
  return trimmed || undefined;
}

function getTextContent(node: XmlNode | undefined): string | undefined {
  if (!node || !node.innerXML) {
    return undefined;
  }

  // Strip literal XML/HTML tags BEFORE decoding entities so escaped text like
  // `&lt;script&gt;` in a title renders literally as `<script>` instead of vanishing.
  const parts = node.innerXML.split(CDATA_SPLIT_REGEX);
  let text = '';
  for (const part of parts) {
    if (part.startsWith('<![CDATA[') && part.endsWith(']]>')) {
      text += decodeHtmlEntities(part.slice(9, -3).replace(/<[^>]*>/g, ' '));
    } else if (part) {
      text += decodeHtmlEntities(part.replace(/<[^>]*>/g, ' '));
    }
  }

  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized || undefined;
}

export const rssParser = new RSSParser();
