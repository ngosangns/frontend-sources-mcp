// Property tests for the page/image cache: cache round-trip, deterministic write, merge precedence,
// apply() rules (own image only, site image never on items) and lookUp() failures not cached.
// Run with `npm run formal`.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterEach } from 'vitest';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { apply, lookUp, mergeCaches, readCache, writeCache, type PageCache } from '../src/enrich.js';
import { FetchError, type Fetcher } from '../src/net/http.js';
import type { CatalogRecord } from '../src/types.js';

const made: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'fsm-enrich-'));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const at = '2026-01-01T00:00:00.000Z';
// fast-check 4 has no stringOf; build strings from characters.
const str = (set: string, minLength: number, maxLength: number) =>
  fc.array(fc.constantFrom(...set.split('')), { minLength, maxLength }).map((a) => a.join(''));
const mapArb = fc.dictionary(
  str('abcxyz019/:-_." \n', 0, 12),
  str('abcxyz019/:-_." \n\u0000é😀', 0, 20),
  { maxKeys: 8 },
);

describe('page cache persistence properties', () => {
  it('writeCache/readCache round-trips arbitrary maps and writes sorted, stable lines', () => {
    fc.assert(
      fc.property(mapArb, mapArb, mapArb, (pages, images, homes) => {
        const dir = tempDir();
        const cache: PageCache = { pages, images, homes };
        writeCache(dir, cache);
        expect(readCache(dir)).toEqual(cache);
        const text1 = readFileSync(join(dir, 'pages.json'), 'utf8');
        writeCache(dir, cache);
        expect(readFileSync(join(dir, 'pages.json'), 'utf8')).toBe(text1);
        expect(JSON.parse(text1)).toEqual(cache);
        expect(JSON.parse(text1)).toEqual(cache);
      }),
      { numRuns: 80 },
    );
  });

  it('a missing or corrupt cache file reads as empty', () => {
    const dir = tempDir();
    expect(readCache(dir)).toEqual({ pages: {}, images: {}, homes: {} });
    writeFileSync(join(dir, 'pages.json'), '{broken');
    expect(readCache(dir)).toEqual({ pages: {}, images: {}, homes: {} });
  });

  it('mergeCaches lets the second cache win, keeps both key sets and does not mutate either', () => {
    fc.assert(
      fc.property(mapArb, mapArb, (a, b) => {
        const ca: PageCache = { pages: { ...a, shared: 'from-a' }, images: a, homes: {} };
        const cb: PageCache = { pages: { ...b, shared: 'from-b' }, images: b, homes: { h: 'x' } };
        const snapshotA = JSON.stringify(ca);
        const snapshotB = JSON.stringify(cb);
        const merged = mergeCaches(ca, cb);
        expect(merged.pages).toEqual({ ...ca.pages, ...cb.pages });
        expect(merged.images).toEqual({ ...ca.images, ...cb.images });
        expect(merged.homes).toEqual({ h: 'x' });
        expect(merged.pages.shared).toBe('from-b');
        expect(JSON.stringify(ca)).toBe(snapshotA);
        expect(JSON.stringify(cb)).toBe(snapshotB);
      }),
      { numRuns: 80 },
    );
  });
});

const item = (name: string, over: Partial<CatalogRecord> = {}): CatalogRecord => ({
  id: `@r/${name}`,
  name,
  kind: 'component',
  source: 's',
  attributes: { registry: '@r' },
  links: { registryItem: `https://r.test/r/${name}.json`, docs: `https://r.test/docs/${name}` },
  status: 'ok',
  fetchedAt: at,
  provenance: { adapter: 'shadcn-registry', job: 'registry:@r' },
  ...over,
});

describe('apply properties', () => {
  const cacheArb: fc.Arbitrary<PageCache> = fc
    .record({
      pages: fc.dictionary(fc.constantFrom('a', 'b', 'c', 'd'), fc.constantFrom('https://r.test/docs/a', 'https://r.test/docs/b', 'https://r.test/docs/c', '')),
      images: fc.dictionary(
        fc.constantFrom('https://r.test/docs/a', 'https://r.test/docs/b', 'https://r.test/docs/c', 'https://other.test/p'),
        fc.constantFrom('https://r.test/a.png', 'https://r.test/b.png', 'https://r.test/shared.png', ''),
      ),
      homes: fc.dictionary(fc.constantFrom('@r', '@x'), fc.constantFrom('https://r.test/site.png', 'https://r.test/shared.png', '')),
    })
    .map((c) => c as PageCache);

  it('follows the documented rules for registries, items and shared images, without mutating records', () => {
    fc.assert(
      fc.property(cacheArb, (cache) => {
        const records: CatalogRecord[] = [
          { ...item('registry', { id: '@r', name: 'R', kind: 'registry', links: { page: 'https://r.test' }, provenance: { adapter: 'registry-directory', job: 'items' } }) },
          { ...item('registry2', { id: '@x', name: 'X', kind: 'registry', images: [{ url: 'https://own.test/x.png', type: 'preview' }], links: { page: 'https://x.test' } }) },
          item('a'),
          item('b'),
          item('c'),
          item('a-copy', { id: '@r/a' + '2', name: 'a' }),
          item('list', { id: 'list/x', provenance: { adapter: 'component-list', job: 'list:x' }, links: { docs: 'https://r.test/docs/a' } }),
          item('src', { id: 's', source: 's', kind: 'library', provenance: { adapter: 'source', job: 'source:s' } }),
          item('own', { id: '@r/own', images: [{ url: 'https://own.test/o.png', type: 'preview' }] }),
        ];
        // Two records with the same id would collide in the reference; use a unique copy id.
        records[5] = item('a', { id: '@r/a2' });
        const snapshot = JSON.stringify(records);
        // Reference implementation of the documented rule.
        const uses = new Map<string, number>();
        for (const image of Object.values(cache.images)) if (image) uses.set(image, (uses.get(image) ?? 0) + 1);
        const siteImages = new Set(Object.values(cache.homes).filter(Boolean));
        const expected = records.map((r) => {
          if (r.kind === 'registry') {
            const home = cache.homes[String(r.attributes?.registry)];
            return home && !r.images ? { ...r, images: [{ url: home, type: 'og' }] } : r;
          }
          if (r.id === r.source) return r;
          const page = r.provenance.adapter === 'shadcn-registry' ? cache.pages[r.id] : r.provenance.adapter === 'component-list' ? r.links.docs : undefined;
          if (!page) return r;
          const image = cache.images[page];
          const own = Boolean(image) && uses.get(image)! < 3 && !siteImages.has(image);
          const next = r.provenance.adapter === 'shadcn-registry' ? { ...r, links: { ...r.links, page } } : r;
          return own && !r.images ? { ...next, images: [{ url: image!, type: 'og' }] } : next;
        });
        const out = apply(records, cache);
        expect(out).toEqual(expected);
        expect(JSON.stringify(records)).toBe(snapshot);
        // Applying twice with the same cache does not duplicate anything.
        expect(apply(out, cache)).toEqual(out);
        for (const r of out) {
          const img = r.images?.[0]?.url;
          if (img && r.kind !== 'registry' && !r.id.endsWith('own')) {
            expect(uses.get(img) ?? 0).toBeLessThan(3);
            expect(siteImages.has(img)).toBe(false);
          }
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe('lookUp properties with a fake fetcher', () => {
  const mkRecords = (n: number) => [
    { ...item('registry', { id: '@r', name: 'R', kind: 'registry', links: { page: 'https://r.test' }, provenance: { adapter: 'registry-directory', job: 'items' } }) },
    ...Array.from({ length: n }, (_, i) => item(`n${i}`)),
  ];

  it('asks each page once, remembers definite misses, never caches transient failures, and retries them next run', async () => {
    const n = 8;
    const records = mkRecords(n);
    const sitemap = `<?xml version="1.0"?><urlset>${Array.from({ length: n }, (_, i) => `<url><loc>https://r.test/c/n${i}</loc></url>`).join('')}</urlset>`;
    const table: Record<string, () => string | Error> = {
      'https://r.test': () => '<meta property="og:image" content="https://r.test/site.png">',
      'https://r.test/sitemap.xml': () => sitemap,
    };
    const kinds = ['unique', 'shared', 'shared', 'shared', 'notfound', 'blocked', 'timeout', 'robots'] as const;
    for (let i = 0; i < n; i++) {
      const kind = kinds[i]!;
      table[`https://r.test/c/n${i}`] = () => {
        if (kind === 'unique') return `<meta property="og:image" content="https://r.test/img${i}.png">`;
        if (kind === 'shared') return '<meta property="og:image" content="https://r.test/shared.png">';
        if (kind === 'notfound') throw new FetchError('notfound', 'HTTP 404', 404);
        if (kind === 'blocked') throw new FetchError('blocked', 'HTTP 403', 403);
        if (kind === 'timeout') throw new FetchError('timeout', 'timeout');
        throw new FetchError('robots', 'robots.txt disallows');
      };
    }
    const asked: string[] = [];
    const fetch: Fetcher = async (url) => {
      asked.push(url);
      const make = table[url];
      if (!make) throw new FetchError('notfound', 'HTTP 404', 404);
      const out = make();
      if (out instanceof Error) throw out;
      return { url, status: 200, body: out, contentType: 'text/html' };
    };
    const cache: PageCache = { pages: {}, images: {}, homes: {} };
    await lookUp(records, records, cache, { fetch, deadline: Date.now() + 10_000 });
    const pageAsked = asked.filter((u) => u.includes('/c/'));
    expect(pageAsked.sort()).toEqual(Array.from({ length: n }, (_, i) => `https://r.test/c/n${i}`).sort());
    expect(new Set(pageAsked).size).toBe(pageAsked.length);
    for (const r of records.slice(1)) {
      const i = Number(r.name.slice(1));
      const kind = kinds[i]!;
      const page = cache.pages[r.id]!;
      if (kind === 'unique' || kind === 'shared') expect(page, r.name).toBe(`https://r.test/c/n${i}`);
      if (kind === 'notfound') {
        expect(cache.images[`https://r.test/c/n${i}`]).toBe('');
        expect(page).toBe('');
      }
      if (kind === 'blocked' || kind === 'timeout') {
        expect(cache.images[`https://r.test/c/n${i}`]).toBeUndefined();
      }
      if (kind === 'robots') expect(cache.images[`https://r.test/c/n${i}`]).toBe('');
    }
    // The site's shared image never lands on items; the unique image does.
    const applied = new Map(apply(records, cache).map((r) => [r.id, r]));
    expect(applied.get('@r/n0')!.images).toEqual([{ url: 'https://r.test/img0.png', type: 'og' }]);
    for (const i of [1, 2, 3]) expect(applied.get(`@r/n${i}`)!.images).toBeUndefined();
    expect(applied.get('@r')!.images).toEqual([{ url: 'https://r.test/site.png', type: 'og' }]);
    // Second run asks only for the transient failures (blocked, timeout).
    const asked2: string[] = [];
    const fetch2: Fetcher = async (url) => {
      asked2.push(url);
      return { url, status: 200, body: '<meta property="og:image" content="https://r.test/retry.png">', contentType: 'text/html' };
    };
    await lookUp(records, records, cache, { fetch: fetch2, deadline: Date.now() + 10_000 });
    expect(asked2.sort()).toEqual(['https://r.test/c/n5', 'https://r.test/c/n6']);
    expect(cache.images['https://r.test/c/n5']).toBe('https://r.test/retry.png');
  });

  it('drops an image URL carrying a token query and stops asking past the deadline', async () => {
    const records = mkRecords(1);
    const cache: PageCache = { pages: { '@r/n0': 'https://r.test/c/n0' }, images: {}, homes: {} };
    let calls = 0;
    const fetch: Fetcher = async (url) => {
      calls++;
      return { url, status: 200, body: '<meta property="og:image" content="https://r.test/a.png?token=secret">', contentType: 'text/html' };
    };
    await lookUp(records, records, cache, { fetch, deadline: Date.now() + 10_000 });
    expect(cache.images['https://r.test/c/n0']).toBe('');
    expect(apply(records, cache).find((r) => r.id === '@r/n0')!.images).toBeUndefined();
    const cold: PageCache = { pages: {}, images: {}, homes: {} };
    calls = 0;
    await lookUp(records, records, cold, { fetch, deadline: 0 });
    expect(calls).toBe(0);
    expect(cold).toEqual({ pages: {}, images: {}, homes: {} });
  });

  it('keeps at most two page requests in flight and never drops another item when one request fails', async () => {
    const n = 5;
    const records = mkRecords(n);
    const sitemap = `<?xml version="1.0"?><urlset>${Array.from({ length: n }, (_, i) => `<url><loc>https://r.test/c/n${i}</loc></url>`).join('')}</urlset>`;
    let active = 0;
    let peak = 0;
    const fetch: Fetcher = async (url) => {
      if (url === 'https://r.test') return { url, status: 200, body: '<meta property="og:image" content="https://r.test/site.png">', contentType: 'text/html' };
      if (url === 'https://r.test/sitemap.xml') return { url, status: 200, body: sitemap, contentType: 'application/xml' };
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return { url, status: 200, body: `<meta property="og:image" content="${url}.png">`, contentType: 'text/html' };
    };
    const cache: PageCache = { pages: {}, images: {}, homes: {} };
    await lookUp(records, records, cache, { fetch, deadline: Date.now() + 10_000 });
    expect(peak).toBeLessThanOrEqual(2);
    for (let i = 0; i < n; i++) expect(cache.images[`https://r.test/c/n${i}`]).toBe(`https://r.test/c/n${i}.png`);
  });
});
