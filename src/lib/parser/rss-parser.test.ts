import { describe, expect, it } from 'vitest';
import { rssParser } from './rss-parser';

describe('RSSParser hardening and format support', () => {
  it('recovers from unclosed inline HTML tags without corrupting subsequent items', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
        <channel>
          <title>Tech News</title>
          <item>
            <title>First &lt;script&gt; Story</title>
            <link>https://example.com/1</link>
            <description>Line 1<br>Line 2<img src="https://example.com/a.jpg">End</description>
            <guid>1</guid>
          </item>
          <item>
            <title>Second Story</title>
            <link>https://example.com/2</link>
            <description>Still parsed cleanly</description>
            <guid>2</guid>
          </item>
        </channel>
      </rss>`;

    const feed = await rssParser.parse(xml);
    expect(feed.title).toBe('Tech News');
    expect(feed.items).toHaveLength(2);
    expect(feed.items[0].title).toBe('First <script> Story');
    expect(feed.items[1].title).toBe('Second Story');
    expect(feed.items[1].description).toContain('Still parsed cleanly');
  });

  it('does not double-decode HTML entities inside CDATA code blocks', async () => {
    const xml = `<rss version="2.0"><channel><title>Code Blog</title><item>
      <title>Code</title>
      <link>https://example.com/code</link>
      <content:encoded><![CDATA[<pre><code>const x = a &lt; b &amp;&amp; c &gt; d;</code></pre>]]></content:encoded>
    </item></channel></rss>`;

    const feed = await rssParser.parse(xml);
    expect(feed.items[0].content).toContain('&lt; b &amp;&amp; c &gt;');
  });

  it('parses RSS 1.0 (RDF) feeds with dc:date and dc:creator', async () => {
    const xml = `<?xml version="1.0"?>
      <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
        <channel>
          <title>RDF Feed</title>
          <link>https://rdf.example/</link>
          <description>Classic RDF</description>
        </channel>
        <item rdf:about="https://rdf.example/1">
          <title>RDF Entry</title>
          <link>https://rdf.example/1</link>
          <description>Hello RDF</description>
          <dc:creator>Ada</dc:creator>
          <dc:date>2026-12-01T10:00:00Z</dc:date>
        </item>
      </rdf:RDF>`;

    const feed = await rssParser.parse(xml);
    expect(feed.title).toBe('RDF Feed');
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0].author).toBe('Ada');
    expect(feed.items[0].pubDate).toBe('2026-12-01T10:00:00Z');
  });

  it('preserves media:content / enclosure cover images when body lacks img tags', async () => {
    const xml = `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
      <channel><title>Photo Feed</title>
        <item>
          <title>Sunset</title>
          <link>https://photo.example/1</link>
          <description>Golden hour over the ocean</description>
          <media:content url="https://photo.example/sunset.jpg" medium="image" />
        </item>
      </channel></rss>`;

    const feed = await rssParser.parse(xml);
    expect(feed.items[0].description).toContain('https://photo.example/sunset.jpg');
  });
});
