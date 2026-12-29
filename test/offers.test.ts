import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FetchError } from '../src/net/http.js';
import { applyOffers, docsUrls, due, isDocsOf, loadOffers, lookUpDocs, mergeDocs, MAX_OFFERS, type DocsCache } from '../src/offers.js';
import { buildCatalog, providers, search } from '../src/search.js';
import { invalid, loadSources } from '../src/store.js';
import { ACCESS, OFFER_TYPES, type CatalogRecord, type Offer } from '../src/types.js';
import { USES } from '../src/uses.js';
import { merge } from '../src/merge.js';
import { context, tempDir } from './helpers.js';

const at = '2026-01-01T00:00:00.000Z';
const record = (id: string, over: Partial<CatalogRecord> = {}): CatalogRecord => ({
  id, name: id, kind: 'component', source: id, links: {}, status: 'ok', fetchedAt: at, provenance: { adapter: 'x', job: 'j' }, ...over,
});
const provider = (id: string, page: string, name = id) => record(id, { name, kind: 'library', links: { page } });
const feed = (name: string) => `# ${name}\n\n> ${name} is a set of components.\n\n- [Button](https://x.dev/button.md): a button\n${'- more\n'.repeat(15)}`;
const later = { deadline: Date.now() + 60_000 };

describe('where a docs feed is looked for', () => {
  it('asks beside the page and at the root, but not at the root of a shared site', () => {
    expect(docsUrls('https://x.dev/')).toEqual([{ url: 'https://x.dev/llms.txt', wide: false }]);
    expect(docsUrls('https://x.dev/ui/index.html').map((u) => u.url)).toEqual(['https://x.dev/ui/llms.txt', 'https://x.dev/llms.txt']);
    expect(docsUrls('https://github.com/me/lib')).toEqual([]);
    expect(docsUrls('https://me.github.io/lib/').map((u) => u.url)).toEqual(['https://me.github.io/lib/llms.txt']);
  });

  it('takes only a text about this provider', () => {
    const res = (body: string, url = 'https://x.dev/llms.txt', contentType = 'text/plain') => ({ body, url, contentType });
    expect(isDocsOf(res(feed('Magic UI')), 'magicui', 'https://other.dev/')).toBe(true);
    expect(isDocsOf(res(feed('Somebody')), 'Magic UI', 'https://other.dev/')).toBe(false);
    expect(isDocsOf(res(`<!doctype html>${feed('Magic UI')}`), 'Magic UI', 'https://x.dev/')).toBe(false);
    expect(isDocsOf(res(feed('Magic UI'), undefined, 'text/html'), 'Magic UI', 'https://x.dev/')).toBe(false);
    expect(isDocsOf(res(feed('Magic UI'), 'https://github.com/llms.txt'), 'Magic UI', 'https://x.dev/')).toBe(false);
    expect(isDocsOf(res('Magic UI'), 'Magic UI', 'https://x.dev/')).toBe(false);
  });

  it('of a whole site, wants more than the name of the site', () => {
    const res = (body: string) => ({ url: 'https://www.jane.dev/llms.txt', body, contentType: 'text/plain' });
    const home = 'https://jane.dev/ui/start';
    expect(isDocsOf(res(feed('Jane')), 'Jane', home, true)).toBe(false);
    expect(isDocsOf(res(`${feed('Jane')}- https://jane.dev/uikit`), 'Jane', home, true)).toBe(false);
    expect(isDocsOf(res(`${feed('Jane')}- [Components](/ui)`), 'Jane', home, true)).toBe(true);
    expect(isDocsOf(res(`${feed('Jane')}- https://jane.dev/ui/button.md`), 'Jane', home, true)).toBe(true);
    expect(isDocsOf(res(feed('Tahoe UI')), 'Tahoe UI', 'https://jane.dev/tahoeui', true)).toBe(true);
  });
});

describe('looking for docs feeds', () => {
  it('keeps the address and size only, uses the homepage of a repository, and asks nobody twice', async () => {
    const ctx = context({
      'https://a.dev/llms.txt': feed('Alpha'),
      'https://api.github.com/repos/me/beta': JSON.stringify({ full_name: 'me/beta', html_url: 'https://github.com/me/beta', homepage: 'https://beta.dev' }),
      'https://beta.dev/llms.txt': feed('Beta'),
    });
    const cache: DocsCache = {};
    const records = [provider('alpha', 'https://a.dev/'), provider('beta', 'https://github.com/me/beta'), provider('none', 'https://none.dev/'), record('alpha/button', { source: 'alpha', links: { page: 'https://a.dev/button' } })];
    expect(await lookUpDocs(ctx, records, cache, later)).toEqual({ due: 3, checked: 3, found: 2 });
    expect(cache).toEqual({
      alpha: { checked: '2026-01-01', url: 'https://a.dev/llms.txt', bytes: feed('Alpha').length },
      beta: { checked: '2026-01-01', url: 'https://beta.dev/llms.txt', bytes: feed('Beta').length },
      none: { checked: '2026-01-01' },
    });
    expect((await lookUpDocs(ctx, records, cache, later)).due).toBe(0);
  });

  it('asks again within 30 days, not all on one day', () => {
    const start = Date.parse('2026-01-01');
    const days = ['a', 'b', 'c', 'd', '@x', '@magicui'].map((id) => Array.from({ length: 40 }, (_, d) => d).find((d) => due(id, { checked: '2026-01-01' }, start + d * 86_400_000))!);
    expect(Math.max(...days)).toBeLessThanOrEqual(30);
    expect(new Set(days).size).toBeGreaterThan(1);
    expect(due('a', undefined, start)).toBe(true);
  });

  it('drops a feed that is missing three times in a row, and keeps it while the site cannot be reached', async () => {
    const run = async (error: Error) => {
      const cache: DocsCache = { a: { checked: '2025-01-01', url: 'https://a.dev/llms.txt', bytes: 200 } };
      const seen = [];
      for (let i = 0; i < 3; i++) {
        await lookUpDocs(context({ 'https://a.dev/llms.txt': error }), [provider('a', 'https://a.dev/')], cache, later);
        seen.push(Boolean(cache.a!.url));
      }
      return seen;
    };
    expect(await run(new FetchError('notfound', 'HTTP 404', 404))).toEqual([true, true, false]);
    expect(await run(new FetchError('timeout', 'slow'))).toEqual([true, true, true]);
  });

  it('does not take a passing failure for an answer', async () => {
    const cache: DocsCache = {};
    await lookUpDocs(context({ 'https://a.dev/llms.txt': new FetchError('timeout', 'slow') }), [provider('a', 'https://a.dev/')], cache, later);
    expect(due('a', cache.a, Date.parse(at))).toBe(true);
  });

  it('prefers the newer of two caches', () => {
    expect(mergeDocs({ a: { checked: '2026-01-02', url: 'https://n.dev/' }, b: { checked: '2026-01-01' } }, { a: { checked: '2026-01-01' }, b: { checked: '2026-01-03', url: 'https://b.dev/' } }))
      .toEqual({ a: { checked: '2026-01-02', url: 'https://n.dev/' }, b: { checked: '2026-01-03', url: 'https://b.dev/' } });
  });
});

const offer = (type: Offer['type'], access: Offer['access'] = 'open'): Offer => ({ type, url: `https://x.dev/${type}/${access}`, access });

describe('offers on records and in answers', () => {
  const records = applyOffers([
    provider('lib', 'https://x.dev/', 'Lib'),
    record('lib/button', { name: 'Button', source: 'lib' }),
    provider('plain', 'https://p.dev/', 'Plain'),
    record('plain/button', { name: 'Button', source: 'plain' }),
    record('@r', { kind: 'registry', source: 'lib', attributes: { registry: '@r' } }),
    record('@r/card', { name: 'Card', source: 'lib', attributes: { registry: '@r' } }),
    record('tweak', { kind: 'tool', name: 'Tweak' }),
  ], { lib: { checked: '2026-01-01', url: 'https://x.dev/llms.txt', bytes: 900 }, '@r': { url: 'https://r.dev/llms.txt' } }, { lib: [offer('figma', 'paid'), offer('mcp', 'login'), offer('skill')] },
  [{ id: 'tweak', name: 'Tweak', kind: 'tool', group: 'g', adapter: 'page', does: ['palette'] }]);
  const catalog = buildCatalog({ dir: '', records, index: { schemaVersion: 1, generatedAt: at, total: records.length, counts: {}, files: [], jobs: {} } });

  it('puts them on providers only, free ones first, in a form the schema takes', () => {
    expect(records.filter((r) => r.offers).map((r) => r.id)).toEqual(['lib', '@r']);
    expect(records[0]!.offers!.map((o) => o.type)).toEqual(['docs', 'skill', 'mcp', 'figma']);
    expect(records.map((r) => invalid(JSON.parse(JSON.stringify(r)))).filter(Boolean)).toEqual([]);
    const many = applyOffers([provider('lib', 'https://x.dev/')], {}, { lib: Array.from({ length: 12 }, () => offer('mcp')) }, []);
    expect(many[0]!.offers).toHaveLength(MAX_OFFERS);
  });

  it('filters items by what their provider has, and says it once per provider', () => {
    const found = search(catalog, { offer: 'mcp', kind: 'component' });
    expect(found.results.map((r) => r.id).sort()).toEqual(['@r/card', 'lib/button']);
    expect(found.providers).toEqual({ lib: [offer('mcp', 'login')], '@r': [offer('mcp', 'login')] });
    expect(search(catalog, { offer: '-docs', kind: 'component' }).results.map((r) => r.id)).toEqual(['plain/button']);
    expect(() => search(catalog, { offer: 'mpc' })).toThrow('unknown offer');
  });

  it('leaves an answer without that filter as it was', () => {
    const plain = search(catalog, { text: 'button' });
    expect(plain.providers).toBeUndefined();
    expect(JSON.stringify(plain)).not.toContain('mcp');
  });

  it('joins the offers of a registry with those of its source', () => {
    expect(providers(catalog, ['@r/card', 'lib/button', 'plain'])!['@r']!.map((o) => o.type)).toEqual(['docs', 'docs', 'skill', 'mcp', 'figma']);
    expect(providers(catalog, ['plain', 'plain/button'])).toBeUndefined();
  });

  it('finds a tool by its job, as a filter and in plain words', () => {
    expect(search(catalog, { does: 'palette' }).results.map((r) => r.id)).toEqual(['tweak']);
    expect(search(catalog, { text: 'color palette generator' }).results[0]!.id).toBe('tweak');
    expect(() => search(catalog, { does: 'magic' })).toThrow('unknown does');
  });

  it('a new check date alone is no change', () => {
    const old = [{ ...records[0]!, provenance: { adapter: 'x', job: 'source:lib' } }];
    const fresh = structuredClone(old);
    fresh[0]!.fetchedAt = '2026-02-01T00:00:00.000Z';
    fresh[0]!.offers![0]!.checked = '2026-02-01';
    const out = merge(old, {}, [{ id: 'source:lib', source: 'lib', records: fresh }], '2026-02-01T00:00:00.000Z');
    expect(out.report.changed).toEqual([]);
    expect(out.records[0]).toMatchObject({ fetchedAt: at });
    expect(out.records[0]!.offers![0]!.checked).toBe('2026-02-01');
  });
});

describe('hand-written lists', () => {
  it('offers.json names known providers, pins skills and says who can use what', () => {
    const known = new Set(loadSources().map((s) => s.id));
    for (const [id, offers] of Object.entries(loadOffers())) {
      expect(id.startsWith('@') || known.has(id), id).toBe(true);
      expect(offers.length, id).toBeLessThan(MAX_OFFERS);
      for (const o of offers) {
        expect(OFFER_TYPES).toContain(o.type);
        expect(ACCESS).toContain(o.access);
        expect(invalid(record('x', { offers: [o] })), `${id} ${o.type}`).toBeUndefined();
        expect(o.checked, id).toMatch(/^\d{4}-\d\d-\d\d$/);
        // A skill in a repository is linked at the commit that was looked at.
        if (o.type === 'skill' && o.url.startsWith('https://github.com/')) expect(o.url, id).toContain(`/tree/${o.ref}`);
      }
    }
  });

  it('uses are from the closed list, which the schema repeats', () => {
    for (const s of loadSources()) for (const use of s.does ?? []) expect(USES, s.id).toContain(use);
    const schema = JSON.parse(readFileSync(new URL('../schema/record.schema.json', import.meta.url), 'utf8'));
    expect(schema.properties.does.items.enum).toEqual(USES);
    expect(schema.properties.offers.items.properties.type.enum).toEqual([...OFFER_TYPES]);
  });
});

it('the scan names servers, skills and token files of a project, and never their secrets', () => {
  const dir = tempDir();
  mkdirSync(join(dir, '.claude/skills/polish'), { recursive: true });
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { docs: { command: 'x', env: { KEY: 'sk-secret' } } } }));
  writeFileSync(join(dir, '.claude/skills/polish/SKILL.md'), '# x');
  writeFileSync(join(dir, 'src/design-tokens.json'), '{}');
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const script = fileURLToPath(new URL('../skills/ns-swap-internal-ui/scripts/scan.mjs', import.meta.url));
  const out = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' }).stdout;
  expect(out).toContain('MCP servers of the project: docs (.mcp.json)');
  expect(out).toContain('skills of the project: polish');
  expect(out).toContain('token files: src/design-tokens.json');
  expect(out).not.toContain('sk-secret');
});
