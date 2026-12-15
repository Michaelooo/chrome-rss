// @vitest-environment jsdom
import { readFileSync, copyFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import fc from 'fast-check';
import { afterEach, expect, it, vi } from 'vitest';
import { FeedFetcher } from '../src/lib/fetcher/feed-fetcher';
import { chatCompletion, getConfiguredAIProviders } from '../src/lib/ai/client';
import { buildDigestPrompt, parseJSONResponse } from '../src/lib/ai/prompts';
import { normalizeSettings } from '../src/lib/storage/db';
import { buildArticleDocument, selectArticleContent } from '../src/lib/content/article-document';

afterEach(() => vi.restoreAllMocks());

/**
 * 优先走 corepack：某些开发环境会把自带的 pnpm 11 放进 PATH，
 * 直接 spawn('pnpm') 会绕过 package.json 的 packageManager 版本检查。
 */
function runPnpm(args, options) {
  const viaCorepack = spawnSync('corepack', ['pnpm', ...args], options);
  if (viaCorepack.error?.code === 'ENOENT') {
    return spawnSync('pnpm', args, options);
  }
  return viaCorepack;
}

it('decodes feed bytes with the HTTP charset first, then XML prolog, then UTF-8 (fea32fa)', async () => {
  const gb2312 = { 中: 'd6d0', 文: 'cec4', 订: 'b6a9', 阅: 'd4c4' };
  const text = fc.array(fc.constantFrom(...Object.keys(gb2312)), { minLength: 1, maxLength: 15 });
  const alias = fc.constantFrom('GB2312', 'GbK', 'gb18030');
  const get = vi.spyOn(globalThis, 'fetch');
  await fc.assert(fc.asyncProperty(text, alias, async (chars, encoding) => {
    const title = chars.join('');
    const legacy = Buffer.from(chars.map(char => gb2312[char]).join(''), 'hex');
    for (const [header, prolog, bytes] of [
      [encoding, 'UTF-8', legacy], [undefined, encoding, legacy],
      ['utf-8', encoding, Buffer.from(title)], ['unsupported-charset', undefined, Buffer.from(title)],
      [undefined, undefined, Buffer.from(title)],
    ]) {
      const declaration = prolog ? '<?xml version="1.0" encoding="' + prolog + '"?>' : '';
      const xml = Buffer.concat([Buffer.from(declaration + '<rss><channel><title>'), bytes, Buffer.from('</title></channel></rss>')]);
      get.mockResolvedValueOnce(new Response(xml, { headers: { 'Content-Type': 'application/rss+xml' + (header ? '; charset=' + header : '') } }));
      expect((await new FeedFetcher().fetchFeed('https://feed.example/rss')).title).toBe(title);
    }
  }), { numRuns: 25 });
});

it('preserves JSON values in bare and fenced provider results (f0d76c1)', () => {
  const fence = String.fromCharCode(96).repeat(3);
  fc.assert(fc.property(fc.jsonValue(), fc.constantFrom('', 'json', 'JSON'), fc.constantFrom('\n', '\r\n'), (value, lang, newline) => {
    const json = JSON.stringify(value);
    const expected = JSON.parse(json);
    expect(parseJSONResponse(json)).toEqual(expected);
    expect(parseJSONResponse(' \n' + fence + lang + newline + json + newline + fence + '  ')).toEqual(expected);
  }), { numRuns: 100 });
});

it('recovers complete digest objects before an unfinished final entry (5565921)', () => {
  fc.assert(fc.property(fc.array(fc.record({ title: fc.string(), rank: fc.nat() }), { minLength: 1, maxLength: 8 }), rows => {
    const prefix = JSON.stringify(rows).slice(0, -1);
    expect(parseJSONResponse(prefix + ',{"title":"unfinished')).toEqual(rows);
  }));
});

it('constructs readable Chinese digest instructions and retains every source title in order (5565921)', () => {
  fc.assert(fc.property(fc.array(fc.string({ maxLength: 40 }), { maxLength: 10 }), titles => {
    const rows = titles.map((title, i) => ({ title, summary: '摘要 ' + i, feedTitle: '来源 ' + i }));
    const [system, input] = buildDigestPrompt(rows);
    expect(system.content).toContain('过去 24 小时');
    expect(system.content).toContain('不要重复原文标题');
    expect(system.content).toMatch(/^- summary: .+核心要点.+|^- summary: .+要点描述/m);
    expect(system.content).not.toContain('\uFFFD');
    const lines = rows.map((row, i) => (i + 1) + '. ' + row.title + '\n   摘要: ' + row.summary + '\n   来源: ' + row.feedTitle);
    expect(input.content).toBe(lines.join('\n'));
  }));
});

it('sends the declared budget and returns localized errors across request failures (5565921)', async () => {
  const get = vi.spyOn(globalThis, 'fetch');
  const provider = { id: 'primary', name: '测试服务', model: 'test', endpoint: 'https://ai.example/v1', apiKey: 'fake-property-key' };
  const config = { providers: [provider], timeoutMs: 5000 };
  const failure = fc.oneof(fc.integer({ min: 400, max: 599 }), fc.constantFrom('network', 'malformed', 'empty'));
  await fc.assert(fc.asyncProperty(failure, fc.string(), async (kind, content) => {
    const messages = [{ role: 'user', content }];
    if (kind === 'network') get.mockRejectedValueOnce(new Error('mock network failure'));
    else if (typeof kind === 'number') get.mockResolvedValueOnce(new Response(null, { status: kind }));
    else get.mockResolvedValueOnce(new Response(kind === 'empty' ? '{}' : '{'));
    await expect(chatCompletion(config, messages)).rejects.toThrow(/[\u4e00-\u9fff]/);
    const [url, options] = get.mock.lastCall;
    expect(url).toBe(provider.endpoint + '/chat/completions');
    expect(JSON.parse(options.body)).toMatchObject({ max_tokens: 4096, messages });
    const defaults = normalizeSettings({ aiApiKey: 'fake', aiModel: 'model' + content });
    expect(getConfiguredAIProviders(defaults)[0].endpoint).toBe('https://api.openai.com/v1');
  }), { numRuns: 40 });
});

it('restores encoded safe article tags and tolerates missing fullContent (c850453, b3ab92e)', async () => {
  const word = fc.stringMatching(/^[A-Za-z0-9]{1,20}$/);
  await fc.assert(fc.asyncProperty(word, fc.constantFrom('p', 'h2', 'blockquote'), fc.boolean(), async (title, tag, hasFull) => {
    const html = '&lt;' + tag + '&gt;' + title + '&lt;/' + tag + '&gt;&lt;img src="/' + title + '.png"&gt;';
    const article = { id: '1', title, link: 'https://article.example/post', description: html };
    if (hasFull) article.fullContent = html;
    expect(selectArticleContent(article)?.source).toBe(hasFull ? 'fullContent' : 'description');
    const result = await buildArticleDocument(article);
    const doc = new DOMParser().parseFromString(result.canonicalHtml, 'text/html');
    expect(doc.querySelector(tag)?.textContent).toBe(title);
    expect(doc.querySelector('img')?.getAttribute('src')).toBe('https://article.example/' + title + '.png');
  }), { numRuns: 25 });
});

it('gets its pnpm pin from package.json and resolves public package URLs (05f6d1b, 30b0eb1)', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  expect(manifest.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+(\+sha\d+\.[a-f0-9]+)?$/);
  const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
  const setup = workflow.split(/^\s*- name:/m).find(step => step.includes('uses: pnpm/action-setup@'));
  expect(setup).toBeDefined();
  expect(setup).not.toMatch(/^\s+version:/m);
  expect(workflow).toMatch(/pnpm install --frozen-lockfile/);
  expect(readFileSync('.npmrc', 'utf8')).toMatch(/^registry=https:\/\/registry\.npmjs\.org\/?\s*$/m);
  for (const match of readFileSync('pnpm-lock.yaml', 'utf8').matchAll(/\btarball:\s*['"]?(https?:\/\/[^ ,'"}]+)/g)) {
    expect(new URL(match[1]).origin).toBe('https://registry.npmjs.org');
  }
});

it('accepts the committed lockfile in frozen mode and detects manifest drift (fc6dd50)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rss-frozen-'));
  const storeDir = join(dir, '.pnpm-store');
  const frozen = () => runPnpm(
    ['install', '--frozen-lockfile', '--lockfile-only', '--offline', '--ignore-scripts', `--store-dir=${storeDir}`],
    { cwd: dir, encoding: 'utf8', timeout: 15000 }
  );
  try {
    for (const file of ['.npmrc', 'package.json', 'pnpm-lock.yaml']) copyFileSync(file, join(dir, file));
    const clean = frozen();
    expect(clean.error).toBeUndefined();
    expect(clean.status, clean.stdout + clean.stderr).toBe(0);
    const path = join(dir, 'package.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    manifest.dependencies.react = '0.0.0-fixture';
    writeFileSync(path, JSON.stringify(manifest));
    const drifted = frozen();
    expect(drifted.status).toBe(1);
    expect(drifted.stdout + drifted.stderr).toContain('ERR_PNPM_OUTDATED_LOCKFILE');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('closes mixed nested containers in reverse order when a summary ends after a value', () => {
  fc.assert(fc.property(fc.string(), fc.array(fc.boolean(), {minLength: 1, maxLength: 12}), (value, shapes) => {
    let json = JSON.stringify(value);
    for (const array of shapes) json = array ? '[' + json + ']' : '{"text":' + json + '}';
    expect(parseJSONResponse(json.slice(0, -shapes.length))).toEqual(JSON.parse(json));
  }));
});

it('retains the complete last item of an array received without its closing bracket', () => {
  fc.assert(fc.property(fc.array(fc.jsonValue(), {minLength: 2, maxLength: 5}), rows => {
    const json = JSON.stringify(rows);
    expect(parseJSONResponse(json.slice(0, -1))).toEqual(JSON.parse(json));
  }));
});
