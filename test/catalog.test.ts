import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { Busy, acquireLock } from '../src/lock.js';
import { FetchError, type Fetcher } from '../src/net/http.js';
import { expand } from '../src/dictionary.js';
import { buildLocked, dbKey } from '../src/db.js';
import { buildCatalog, listSources, search, status, supports } from '../src/search.js';
import { SHIPPED_DIR, activeDir, invalid, loadSources, readDataset, writeDataset } from '../src/store.js';
import type { CatalogRecord, Source } from '../src/types.js';
import { select, update } from '../src/update.js';
import { fakeFetch, fixture, tempDir } from './helpers.js';

const at = '2026-01-01T00:00:00.000Z';
const record = (id: string, over: Partial<CatalogRecord> = {}): CatalogRecord => ({
  id, name: id, kind: 'component', source: 's', links: {}, status: 'ok', fetchedAt: at, provenance: { adapter: 'x', job: 'j' }, ...over,
});

describe('schema and shipped data', () => {
  it('accepts a minimal record and rejects unknown fields, kinds and non-web links', () => {
    expect(invalid(record('a'))).toBeUndefined();
    expect(invalid({ ...record('a'), extra: 1 })).toBeTruthy();
    expect(invalid({ ...record('a'), kind: 'thing' })).toBeTruthy();
    expect(invalid(record('a', { links: { page: 'javascript:alert(1)' } }))).toBeTruthy();
    expect(invalid(record('a', { styles: ['pixel', 'glass'] }))).toBeUndefined();
    expect(invalid(record('a', { styles: ['pixel', 'pixel'] }))).toBeTruthy();
    expect(invalid(record('a', { styles: ['not-a-look'] as never }))).toBeTruthy();
  });

  it('every shipped record matches, ids are unique and every source has its own record', () => {
    const data = readDataset(SHIPPED_DIR)!;
    expect(data).toBeDefined();
    const ids = new Set<string>();
    const wrong: string[] = [];
    for (const r of data.records) {
      if (invalid(r) || ids.has(r.id)) wrong.push(r.id);
      ids.add(r.id);
    }
    expect(wrong).toEqual([]);
    expect(data.records.length).toBe(data.index.total);
    expect(loadSources().filter((s) => !ids.has(s.id)).map((s) => s.id)).toEqual([]);
    expect(loadSources()).toHaveLength(603);
  });
});

describe('search', () => {
  const data = [
    record('s', { name: 'Bảng Solid', kind: 'library', source: 's', attributes: { catalogNote: 'Bảng dữ liệu đầy đủ' }, licence: 'MIT', price: 'free' }),
    record('@r/data-table', { name: 'data-table', title: 'Data Table', frameworks: [{ name: 'react' }], attributes: { registry: '@r' } }),
    record('@r/card', { name: 'card', description: 'A card with a table inside', frameworks: [{ name: 'solid', range: '^1.8' }] }),
    record('@r/table', { name: 'table', category: 'data', frameworks: [{ name: 'solid', range: '^1 || ^2' }] }),
    record('cat-font', { name: 'Inter', kind: 'font', source: 'cat-font', attributes: { sameAs: 'google-fonts/inter', vietnamese: true } }),
    record('google-fonts/inter', { name: 'Inter', kind: 'font', source: 'google-fonts', attributes: { vietnamese: true } }),
    record('fontshare/satoshi', { name: 'Satoshi', kind: 'font', source: 'fontshare', attributes: { vietnamese: false } }),
  ];
  const catalog = buildCatalog({ dir: '', records: data, index: { schemaVersion: 1, generatedAt: at, total: data.length, counts: {}, files: [], jobs: {} } });
  const ids = (q: Parameters<typeof search>[1]) => search(catalog, q).results.map((r) => r.id);

  it('turns Vietnamese UI terms into English ones, with or without accents', () => {
    for (const text of ['bảng', 'bang']) expect(ids({ text }).slice(0, 2)).toContain('@r/table');
    expect(ids({ text: 'thẻ' })).toContain('@r/card');
    expect(ids({ text: 'the' })).not.toContain('@r/card');
    expect(expand('chọn ngày')).toEqual([[['chon', 'ngay'], ['date', 'picker'], ['calendar']]]);
    expect(expand('bang du lieu solid')).toHaveLength(2);
  });

  it('gives the image of the registry or source apart from the item own image', () => {
    const img = (url: string) => [{ url, type: 'og' as const }];
    const small = buildCatalog({ dir: '', index: { schemaVersion: 1, generatedAt: at, total: 4, counts: {}, files: [], jobs: {} }, records: [
      record('s', { images: img('https://s.dev/s.png') }),
      record('@r', { kind: 'registry', source: 'x', attributes: { registry: '@r' }, images: img('https://r.dev/r.png') }),
      record('@r/a', { source: 's', attributes: { registry: '@r' }, links: { registryItem: 'https://r.dev/a.json', page: 'https://r.dev/a' } }),
      record('s/b', { images: img('https://s.dev/b.png'), links: { registryItem: 'https://s.dev/b.json' } }),
    ] });
    const [a, b] = ['@r/a', 's/b'].map((id) => small.get(id)!);
    expect(a!.sourceImage).toBe('https://r.dev/r.png');
    expect(a!.images).toBeUndefined();
    expect(b!.sourceImage).toBeUndefined();
    const found = new Map(search(small, {}).results.concat(search(small, { text: 'a' }).results, search(small, { text: 'b' }).results).map((r) => [r.id, r]));
    expect(found.get('@r/a')).toMatchObject({ url: 'https://r.dev/a', registry: 'https://r.dev/a.json', sourceImage: 'https://r.dev/r.png' });
    expect(found.get('s/b')).toMatchObject({ image: 'https://s.dev/b.png', registry: 'https://s.dev/b.json' });
    expect(found.get('s/b')!.url).toBeUndefined();
  });

  it('finds Vietnamese text with and without accents', () => {
    for (const text of ['bảng dữ liệu', 'bang du lieu', 'BANG DU LIEU']) {
      expect(ids({ text }), text).toEqual(expect.arrayContaining(['s', '@r/data-table', '@r/table']));
    }
    // Text that is Vietnamese in the source itself is found as typed.
    expect(ids({ text: 'đầy đủ' })).toEqual(['s']);
    expect(ids({ text: 'day du' })).toEqual(['s']);
  });

  it('ranks name matches first', () => {
    expect(ids({ text: 'table' })).toEqual(['@r/table', '@r/data-table', '@r/card']);
    expect(ids({ text: 'data table' })[0]).toBe('@r/data-table');
  });

  it('filters by kind, framework and major version, source, licence, price, category, Vietnamese', () => {
    expect(ids({ kind: 'library' })).toEqual(['s']);
    expect(ids({ framework: 'React' })).toEqual(['@r/data-table']);
    expect(ids({ framework: 'solid 2' })).toEqual(['@r/table']);
    expect(ids({ framework: 'solid', text: 'card' })).toEqual(['@r/card']);
    expect(ids({ source: '@r' })).toEqual(['@r/data-table']);
    expect(ids({ licence: 'mit' })).toEqual(['s']);
    expect(ids({ price: 'free' })).toEqual(['s']);
    expect(ids({ category: 'data' })).toEqual(['@r/table']);
    expect(ids({ vietnamese: false })).toEqual(['fontshare/satoshi']);
  });

  it('shows a font listed twice only once, unless a source is asked for', () => {
    expect(ids({ text: 'inter', kind: 'font' })).toEqual(['cat-font']);
    expect(ids({ source: 'google-fonts' })).toEqual(['google-fonts/inter']);
  });

  it('pages', () => {
    const first = search(catalog, { limit: 3 });
    expect(first).toMatchObject({ total: 6, offset: 0, nextOffset: 3 });
    const second = search(catalog, { limit: 3, offset: first.nextOffset });
    expect(second.nextOffset).toBeUndefined();
    expect(new Set([...first.results, ...second.results].map((r) => r.id)).size).toBe(6);
    expect(search(catalog, { limit: 1000 }).results.length).toBeLessThanOrEqual(50);
  });

  it('reads version ranges', () => {
    expect(supports('>=1.6.0', '2')).toBe(true);
    expect(supports('>=1.6 <2', '2')).toBe(false);
    expect(supports('^1.8.0', '1')).toBe(true);
    expect(supports('2.0.0-beta.1', '1')).toBe(false);
    expect(supports('*', '2')).toBe(true);
  });

  it('lists sources with counts and facets, and reports status', () => {
    expect(listSources(catalog, {}).sources.map((s) => s.id)).toContain('s');
    expect(listSources(catalog, {}).facets!.kind).toMatchObject({ component: 3, font: 3 });
    expect(status(catalog)).toMatchObject({ records: 7 });
  });
});

describe('shipped styles', () => {
  const catalog = buildCatalog(readDataset(SHIPPED_DIR)!);
  const ids = (q: Parameters<typeof search>[1]) => search(catalog, q).results.map((r) => r.id);

  it('lists the pixel kits for button with look pixel, and pixel fonts with Vietnamese', () => {
    const buttons = ids({ text: 'button', look: 'pixel', limit: 50 });
    for (const kit of ['8bitcn', 'pixelact-ui', 'bricked', 'mekai-ui']) {
      expect(buttons.some((id) => id.startsWith(`@${kit}/`)), kit).toBe(true);
    }
    const fonts = search(catalog, { text: 'pixel font', kind: 'font', vietnamese: true, limit: 20 }).results.map((r) => r.name);
    expect(fonts).toEqual(expect.arrayContaining(['VT323', 'Handjet', 'Tiny5']));
  });

  it('finds pixel buttons from a Vietnamese query with the look word', () => {
    const found = ids({ text: 'nút kiểu pixel', limit: 50 });
    expect(found.some((id) => /button/.test(id) && /^@(8bitcn|pixelact-ui|bricked|mekai-ui)\//.test(id))).toBe(true);
  });
});

describe('search database', () => {
  it('is built once when several servers start together, and again only when the data changes', async () => {
    const dir = tempDir();
    const before = process.env.FRONTEND_SOURCES_DATA_DIR;
    process.env.FRONTEND_SOURCES_DATA_DIR = tempDir();
    try {
      writeDataset(dir, [record('a')], {}, at);
      let builds = 0;
      const build = async () => {
        builds++;
        await new Promise((r) => setTimeout(r, 30));
        const { buildDb } = await import('../src/db.js');
        buildDb(dir);
      };
      const paths = await Promise.all(Array.from({ length: 6 }, () => buildLocked(dir, build)));
      expect([builds, new Set(paths).size]).toEqual([1, 1]);
      await buildLocked(dir, build);
      expect(builds).toBe(1);
      const key = dbKey(readDataset(dir)!.index);
      writeDataset(dir, [record('a'), record('b')], {}, at);
      expect(dbKey(readDataset(dir)!.index)).not.toBe(key);
      await buildLocked(dir, build);
      expect(builds).toBe(2);
    } finally {
      if (before === undefined) delete process.env.FRONTEND_SOURCES_DATA_DIR;
      else process.env.FRONTEND_SOURCES_DATA_DIR = before;
    }
  });
});

// ---- updates, with no network ----

const sources: Source[] = [
  { id: 'lib', name: 'Lib', url: 'https://lib.dev', kind: 'library', group: 'headless', adapter: 'component-list' },
  { id: 'other', name: 'Other', url: 'https://other.dev', kind: 'tool', group: 'build', adapter: 'page' },
];
const llms = (n: number) => Array.from({ length: n }, (_, i) => `- [C${i}](https://lib.dev/docs/components/c${i}): Component ${i}`).join('\n');
const site = (n = 20, extra: Record<string, string | Error> = {}) => fakeFetch({ 'https://lib.dev': fixture('page.html'), 'https://other.dev': fixture('page.html'), 'https://lib.dev/llms.txt': llms(n), ...extra });
const run = (dir: string, fetch: Fetcher, over = {}) => update({ dir, sources, fetch, ...over });
const byId = (dir: string) => new Map(readDataset(dir)!.records.map((r) => [r.id, r]));

describe('update', () => {
  it('writes the data and reports what was added, changed and removed', async () => {
    const dir = tempDir();
    expect((await run(dir, site())).report).toMatchObject({ added: 22, changed: 0, removed: 0, failed: 0 });
    const later = { now: () => new Date('2030-01-01T00:00:00Z') };
    const first = byId(dir).get('lib/c3')!.fetchedAt;
    expect((await run(dir, site(), later)).report).toMatchObject({ added: 0, changed: 0, removed: 0 });
    expect(byId(dir).get('lib/c3')!.fetchedAt).toBe(first);
    const third = await run(dir, site(19, { 'https://lib.dev/llms.txt': llms(19).replace('Component 3', 'New words') }));
    expect(third.report).toMatchObject({ added: 0, changed: 1, removed: 1 });
    expect(byId(dir).get('lib/c3')!.description).toBe('New words');
  });

  it('a failed source keeps its old records, marked stale', async () => {
    const dir = tempDir();
    await run(dir, site());
    const down = new FetchError('blocked', 'HTTP 403 from lib.dev', 403);
    const state = await run(dir, site(20, { 'https://lib.dev': down, 'https://lib.dev/llms.txt': down }));
    expect(state.report).toMatchObject({ removed: 0, failed: 2 });
    expect(byId(dir).get('lib/c0')).toMatchObject({ status: 'stale' });
    expect(byId(dir).get('lib')).toMatchObject({ status: 'stale', description: expect.stringContaining('SolidJS') });
    expect(readDataset(dir)!.index.jobs['list:lib']!.status).toBe('stale');
    // And it recovers.
    await run(dir, site());
    expect(byId(dir).get('lib/c0')!.status).toBe('ok');
    expect(byId(dir).get('lib')!.status).toBe('ok');
  });

  it('a half-empty answer is treated as a failure', async () => {
    const dir = tempDir();
    await run(dir, site());
    const state = await run(dir, site(4));
    expect(state.report).toMatchObject({ removed: 0, failed: 1 });
    expect(state.report!.examples.failed[0]!.reason).toBe('only 4 of the previous 20 items');
    expect(byId(dir).size).toBe(22);
  });

  it('updates one source or one kind and leaves the rest', async () => {
    const dir = tempDir();
    await run(dir, site());
    const one = site();
    expect((await run(dir, one, { source: 'other' })).total).toBe(1);
    expect(one.asked).toEqual(['https://other.dev']);
    const kind = site();
    expect((await run(dir, kind, { kind: 'component' })).total).toBe(1);
    expect(byId(dir).size).toBe(22);
    await expect(run(dir, site(), { source: 'nope' })).rejects.toThrow('unknown source');
  });

  it('a subset of sources leaves the rest of the catalog alone', async () => {
    const dir = tempDir();
    await run(dir, site());
    const subset = await update({ dir, sources: [sources[0]!], fetch: site(21) });
    expect(subset.report.added).toBe(1);
    expect(byId(dir).get('other')).toBeDefined();
    expect(byId(dir).get('lib/c20')).toBeDefined();
  });

  it('two updates at once: the second is refused and the data stays whole', async () => {
    const dir = tempDir();
    const slow: Fetcher = async (url, o) => (await new Promise((r) => setTimeout(r, 30)), site()(url, o));
    const both = await Promise.allSettled([run(dir, slow), run(dir, slow)]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(Busy);
    expect(byId(dir).size).toBe(22);
    // The lock is released afterwards.
    acquireLock(dir)();
  });

  it('a killed update leaves the old data, and the next run takes over where it stopped', async () => {
    const dir = tempDir();
    await run(dir, site());
    const before = readFileSync(join(dir, 'index.json'), 'utf8');
    // A real process that fetches all but one page, hangs, and gets killed.
    const script = join(tempDir(), 'hang.mjs');
    writeFileSync(script, `
      import { update } from ${JSON.stringify(new URL('../dist/update.js', import.meta.url).href)};
      const sources = ${JSON.stringify(sources)};
      setInterval(() => {}, 1000);
      await update({ dir: ${JSON.stringify(dir)}, sources, fetch: async (url) => {
        if (url === 'https://other.dev') return new Promise(() => {});
        if (url === 'https://lib.dev') return { url, status: 200, body: '<meta name="description" content="from the killed run">', contentType: 'text/html' };
        return { url, status: 200, body: ${JSON.stringify(llms(20))}, contentType: 'text/plain' };
      } });
    `);
    const child = spawn(process.execPath, [script], { stdio: 'ignore' });
    const staging = join(dir, '.cache', 'staging');
    const done = () => existsSync(staging) && readdirSync(staging).flatMap((d) => readdirSync(join(staging, d))).filter((f) => f.endsWith('.json')).length;
    for (let i = 0; i < 200 && done() !== 2; i++) await new Promise((r) => setTimeout(r, 50));
    expect(done()).toBe(2);
    child.kill('SIGKILL');
    await new Promise((r) => child.on('exit', r));
    expect(readFileSync(join(dir, 'index.json'), 'utf8')).toBe(before);
    expect(existsSync(join(dir, 'update.lock'))).toBe(true);

    const fetch = site();
    await run(dir, fetch);
    expect(fetch.asked).toEqual(['https://other.dev']);
    expect(byId(dir).get('lib')!.description).toBe('from the killed run');
    expect(existsSync(staging) ? readdirSync(staging) : []).toEqual([]);
  }, 20_000);

  it('never writes an invalid dataset', async () => {
    const dir = tempDir();
    writeDataset(dir, [record('a')], {}, at);
    expect(() => writeDataset(dir, [record('a'), record('b', { kind: 'nope' as never })], {}, at)).toThrow('invalid record b');
    expect(readDataset(dir)!.records).toHaveLength(1);
  });

  it('uses the newer of the updated and the shipped data', () => {
    const user = tempDir(), shipped = tempDir();
    writeDataset(shipped, [record('a')], {}, '2026-02-01T00:00:00.000Z');
    expect(activeDir(user, shipped)).toBe(shipped);
    writeDataset(user, [record('a')], {}, '2026-03-01T00:00:00.000Z');
    expect(activeDir(user, shipped)).toBe(user);
    writeDataset(shipped, [record('a')], {}, '2026-04-01T00:00:00.000Z');
    expect(activeDir(user, shipped)).toBe(shipped);
  });

  it('selects jobs by what they produced last time', () => {
    const plan = { complete: true, jobs: [{ id: 'registry:@a', source: 's', kinds: ['component', 'block'] as const, run: async () => [] }] };
    const seen = new Map([['registry:@a', new Set(['component' as const])]]);
    expect(select(plan as never, { kind: 'block' }, seen)).toHaveLength(0);
    expect(select(plan as never, { kind: 'block' }, new Map())).toHaveLength(1);
    expect(select(plan as never, { source: '@a' }, seen)).toHaveLength(1);
  });
});

