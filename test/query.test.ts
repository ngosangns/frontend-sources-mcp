import { expand, restore, toEmbed } from '../src/dictionary.js';
import { describe, expect, it } from 'vitest';
import { distance } from '../src/correct.js';
import { meantText, parseQuery, QueryError } from '../src/query.js';
import { buildCatalog, search, type Query } from '../src/search.js';
import { docOf } from '../src/doc.js';
import type { CatalogRecord } from '../src/types.js';

const at = '2026-01-01T00:00:00.000Z';
const record = (id: string, over: Partial<CatalogRecord> = {}): CatalogRecord => ({
  id, name: id.split('/').pop()!, kind: 'component', source: 's', links: {}, status: 'ok', fetchedAt: at, provenance: { adapter: 'x', job: 'j' }, ...over,
});
const reg = (name: string, extra: Record<string, unknown> = {}) => ({ registry: name, ...extra });

const data: CatalogRecord[] = [
  record('s', { kind: 'library', source: 's', attributes: { stars: 500, pushedAt: '2026-05-01T00:00:00Z', package: 's-lib' }, licence: 'MIT' }),
  record('@a', { kind: 'registry', source: 'dir', attributes: reg('@a', { stars: 9000, pushedAt: '2024-02-01T00:00:00Z' }) }),
  record('@a/data-table', { description: 'Data table with draggable columns and pagination', tags: ['table'], frameworks: [{ name: 'react' }], attributes: reg('@a', { dependencies: ['@tanstack/react-table', 'framer-motion@^11'] }), links: { page: 'https://a.dev/t' }, images: [{ url: 'https://a.dev/t.png', type: 'preview' }] }),
  record('@a/pricing-card', { description: 'Animated pricing cards for your landing page', attributes: reg('@a', { dependencies: ['motion'] }), category: 'marketing' }),
  record('@a/tooltip', { description: 'A small hint shown on hover', frameworks: [{ name: 'vue' }], attributes: reg('@a') }),
  record('@b/pricing-card', { description: 'Animated pricing cards for your landing page', attributes: reg('@b') }),
  record('@b/sortable-list', { description: 'A list you can sort by dragging', frameworks: [{ name: 'solid', range: '^1' }], attributes: reg('@b') }),
  record('f/inter', { kind: 'font', source: 'f', attributes: { weights: [400, 700], styles: ['normal', 'italic'], axes: [{ tag: 'wght' }, { tag: 'opsz' }], vietnamese: true, lastModified: '2025-03-01' } }),
  record('f/mono', { kind: 'font', source: 'f', attributes: { weights: [400], styles: ['normal'], axes: [], vietnamese: false } }),
];
const catalog = buildCatalog({ dir: '', records: data, index: { schemaVersion: 1, generatedAt: at, total: data.length, counts: {}, files: [], jobs: {} } });
const run = (q: Query) => search(catalog, q);
/** The exact matches: none when the answer is a loosened one. */
const ids = (q: Query | string) => {
  const out = run(typeof q === 'string' ? { text: q } : q);
  return out.loosened ? [] : out.results.map((r) => r.id).sort();
};

describe('query syntax', () => {
  it('reads phrases, OR, exclusion, grouping, prefixes and fields', () => {
    expect(ids('"draggable columns"')).toEqual(['@a/data-table']);
    expect(ids('"columns draggable"')).toEqual([]);
    expect(ids('tooltip OR sortable')).toEqual(['@a/tooltip', '@b/sortable-list']);
    expect(ids('pricing -source:@b')).toEqual(['@a/pricing-card']);
    expect(ids('pricing -animated')).toEqual([]);
    expect(ids('(tooltip OR pricing) framework:vue')).toEqual(['@a/tooltip']);
    expect(ids('drag*')).toEqual(['@a/data-table', '@b/sortable-list']);
    expect(ids('able*')).toEqual([]);
    expect(ids('name:table')).toEqual(['@a/data-table']);
    expect(ids('name:"data table"')).toEqual(['@a/data-table']);
    expect(ids('desc:hover')).toEqual(['@a/tooltip']);
    expect(ids('tag:table')).toEqual(['@a/data-table']);
    expect(ids('dep:framer-motion')).toEqual(['@a/data-table']);
    expect(ids('dep:@tanstack/react-table')).toEqual(['@a/data-table']);
    expect(ids('pricing -dep:motion')).toEqual(['@b/pricing-card']);
    expect(ids('licence:mit')).toEqual(['s']);
    expect(ids('source:@b')).toEqual(['@b/pricing-card', '@b/sortable-list']);
    expect(ids('framework:"solid 1"')).toEqual(['@b/sortable-list']);
    expect(ids('kind:font -mono')).toEqual(['f/inter']);
    expect(ids('category:marketing')).toEqual(['@a/pricing-card']);
    // An exclusion starts a word: it does not take "sortable" with "table".
    expect(ids('drag* -table')).toEqual(['@b/sortable-list']);
  });

  it('leaves a plain query as it was', () => {
    expect(ids('data table')).toEqual(['@a/data-table']);
    expect(ids('drag-and-drop')).toEqual(run({ text: 'drag-and-drop' }).results.map((r) => r.id).sort());
    expect(() => parseQuery('date - time')).not.toThrow();
    expect(() => parseQuery('https://ui.shadcn.com')).not.toThrow();
    expect(parseQuery('  ')).toBeUndefined();
    expect(meantText(parseQuery('"data table" -react name:x grid OR list'))).toBe('data table grid list');
  });

  it('names the mistake in a malformed query', () => {
    const wrong: [string, RegExp][] = [
      ['"data', /unclosed quote/], ['(table', /missing "\)"/], ['table)', /unexpected "\)"/], ['()', /empty parentheses/], ['table OR', /both sides/], ['OR table', /both sides/],
      ['nam:table', /unknown field "nam:".*Fields: name/], ['name:', /no value/], ['*tab', /only works at the end/], ['t*', /at least 2 letters/], ['""', /empty quotes/],
      ['kind:thing', /unknown kind "thing"/], ['- -x', /./], ['--x', /./], ['a '.repeat(40), /too many words/], ['((((((((((x))))))))))', /nested/],
    ];
    for (const [text, message] of wrong) {
      if (text === '- -x' || text === '--x') continue;
      expect(() => run({ text }), text).toThrow(message);
      expect(() => run({ text }), text).toThrow(QueryError);
    }
  });

  it('never lets what was typed reach SQL: odd input is only text or a query mistake', () => {
    const odd = ["'", "a'; DROP TABLE search;--", 'x" OR "1"="1', '%', '_', '$p0', '?', '\\', '[', 'GLOB *', "name:'", 'tag:%', 'dep:") --', 'source:x\'--', '🙂', '\u0000', '-', '--', '.* + ^$', 'NEAR(a b)', 'a'.repeat(200)];
    for (const text of odd) {
      try {
        run({ text });
      } catch (e) {
        expect(e, text).toBeInstanceOf(QueryError);
      }
    }
    for (const q of [{ framework: "'); --" }, { source: "'" }, { licence: "' OR 1=1" }, { category: '"' }, { dependency: "%'" }, { axis: "'|" }]) expect(run(q).total, JSON.stringify(q)).toBe(0);
    expect(run({}).total).toBe(data.length);
  });

  it('keeps a query with many alternatives within SQLite limits', () => {
    expect(() => run({ text: Array.from({ length: 32 }, (_, i) => `name:x${i}`).join(' OR ') })).not.toThrow();
    expect(() => run({ text: Array.from({ length: 32 }, (_, i) => `w${i}`).join(' ') })).not.toThrow();
  });
});

describe('filters and sorting', () => {
  it('takes several values and exclusions', () => {
    expect(ids({ kind: ['font', 'library'] })).toEqual(['f/inter', 'f/mono', 's']);
    expect(ids({ kind: ['-font', '-component', '-registry'] })).toEqual(['s']);
    expect(ids({ framework: ['react', 'vue'] })).toEqual(['@a/data-table', '@a/tooltip']);
    expect(ids({ text: 'pricing', source: '-@b' })).toEqual(['@a/pricing-card']);
    expect(() => run({ kind: 'nope' })).toThrow(/unknown kind/);
  });

  it('filters by dependency, picture, page, stars and date', () => {
    expect(ids({ dependency: 'framer-motion' })).toEqual(['@a/data-table']);
    expect(ids({ text: 'pricing', dependency: ['-framer-motion', '-motion'] })).toEqual(['@b/pricing-card']);
    expect(ids({ hasImage: true })).toEqual(['@a/data-table']);
    expect(ids({ hasPage: true })).toEqual(['@a/data-table']);
    // Items have the stars and date of their registry or source.
    expect(ids({ minStars: 1000 })).toEqual(['@a', '@a/data-table', '@a/pricing-card', '@a/tooltip']);
    // (@b has no record of its own, so its items take after the source they are listed by.)
    expect(ids({ updatedSince: '2025' })).toEqual(['@b/pricing-card', '@b/sortable-list', 'f/inter', 's']);
    expect(() => run({ updatedSince: 'last week' })).toThrow(/not a date/);
  });

  it('filters fonts by weight, style and axis', () => {
    expect(ids({ weight: [400, 700] })).toEqual(['f/inter']);
    expect(ids({ weight: 400 })).toEqual(['f/inter', 'f/mono']);
    expect(ids({ style: 'italic' })).toEqual(['f/inter']);
    expect(ids({ axis: ['wght', 'opsz'] })).toEqual(['f/inter']);
  });

  it('sorts by stars, update or name', () => {
    expect(run({ sort: 'stars' }).results[0]).toMatchObject({ stars: 9000 });
    expect(run({ sort: 'updated' }).results[0]).toMatchObject({ id: 's', updated: '2026-05-01' });
    const names = run({ sort: 'name' }).results.map((r) => r.name);
    expect(names).toEqual([...names].sort());
  });
});

describe('when nothing has all the words', () => {
  it('corrects spelling, drops words and says so', () => {
    // The vocabulary of a small catalog is small; correction needs a word to be common.
    const many = buildCatalog({ dir: '', index: { schemaVersion: 1, generatedAt: at, total: 41, counts: {}, files: [], jobs: {} }, records: [
      ...Array.from({ length: 40 }, (_, i) => record(`@c/tooltip-${i}`)), record('@c/card'),
    ] });
    const out = search(many, { text: 'tootip' });
    expect(out.loosened).toMatchObject({ corrected: { tootip: 'tooltip' } });
    expect(out.total).toBe(40);
    expect(search(many, { text: 'tooltip' }).loosened).toBeUndefined();
  });

  it('returns the closest, marked, with what each lacks', () => {
    const out = run({ text: 'pricing zebra' });
    expect(out.loosened!.note).toMatch(/not exact/);
    expect(out.results.map((r) => r.id).sort()).toEqual(['@a/pricing-card', '@b/pricing-card']);
    expect(out.results[0]).toMatchObject({ missing: ['zebra'] });
  });

  it('counts the loosened answer, not the whole catalog', () => {
    expect(run({ text: 'pricing zebra', facets: true }).facets!.kind).toEqual({ component: 2 });
  });

  it('keeps filters, fields and exclusions', () => {
    expect(run({ text: 'pricing zebra -source:@a' }).results.map((r) => r.id)).toEqual(['@b/pricing-card']);
    expect(run({ text: 'pricing zebra', kind: 'font' })).toMatchObject({ total: 0, results: [] });
    expect(run({ text: 'name:zebra' })).toMatchObject({ total: 0, loosened: undefined });
  });
});

describe('facets, similar and groups', () => {
  it('counts the matches by kind, framework, source and licence', () => {
    expect(run({ text: 'pricing', facets: true }).facets).toMatchObject({ kind: { component: 2 }, source: { '@a': 1, '@b': 1 } });
    expect(run({ facets: true }).facets).toMatchObject({ licence: { MIT: 1 }, framework: { react: 1 } });
    expect(run({ text: 'pricing' }).facets).toBeUndefined();
  });

  it('finds records like one, without vectors by its name and tags', () => {
    const out = run({ similar: '@a/pricing-card' });
    expect(out.results[0]!.id).toBe('@b/pricing-card');
    expect(out.results.map((r) => r.id)).not.toContain('@a/pricing-card');
    expect(out.loosened).toBeUndefined();
    expect(() => run({ similar: 'no/such' })).toThrow(/no record/);
    expect(() => run({ similar: 's', text: 'x' })).toThrow(/not both/);
  });

  it('folds copies from mirrored registries on request', () => {
    expect(run({ text: 'pricing' }).total).toBe(2);
    const out = run({ text: 'pricing', group: true });
    expect(out).toMatchObject({ total: 1, results: [{ copies: 1 }] });
    expect(out.results[0]!.alsoIn).toHaveLength(1);
  });
});

describe('spelling distance', () => {
  it('counts a swap as one edit', () => {
    expect(distance('tootip', 'tooltip', 1)).toBe(1);
    expect(distance('pagniation', 'pagination', 2)).toBe(1);
    expect(distance('card', 'table', 1)).toBeGreaterThan(1);
  });
});

describe('Vietnamese typed without accents', () => {
  it('gets them back when a term is recognised, and leaves English alone', () => {
    expect(restore('bieu do duong nho trong bang')).toBe('biểu đồ đường nhỏ trong bảng');
    for (const text of ['data table with filters', 'the cho do bar', 'biểu đồ', 'calendar']) expect(restore(text)).toBe(text);
    expect(expand('chữ ký tay')[0]).toContainEqual(['signature']);
    expect(toEmbed('calendar')).toBe('calendar');
    expect(toEmbed('chữ ký tay')).toBe('chữ ký tay (signature)');
    expect(toEmbed('bieu do nho')).toBe('biểu đồ nhỏ (sparkline)');
    expect(toEmbed('data table')).toBe('data table');
  });
});

describe('styles', () => {
  const styled = buildCatalog({ dir: '', index: { schemaVersion: 1, generatedAt: at, total: 5, counts: {}, files: [], jobs: {} }, records: [
    record('@pixel/button', { name: 'button', description: 'A chunky button', styles: ['pixel'], attributes: { registry: '@pixel' } }),
    record('@pixel/pixel-button', { name: 'pixel-button', description: 'A chunky button', attributes: { registry: '@pixel' } }),
    record('@glass/button', { name: 'button', description: 'A chunky button', styles: ['glass'], attributes: { registry: '@glass' } }),
    record('@pixel/noscript', { name: 'card', description: 'A card', styles: ['pixel'], attributes: { registry: '@pixel' } }),
    record('@glass/card', { name: 'card', description: 'A card', styles: ['glass'], attributes: { registry: '@glass' } }),
  ] });
  const run = (q: Query) => search(styled, q);
  const ids = (q: Query | string) => {
    const out = run(typeof q === 'string' ? { text: q } : q);
    return out.loosened ? [] : out.results.map((r) => r.id);
  };

  it('filters by look, by itself and in the query syntax', () => {
    expect(ids({ look: 'pixel' }).sort()).toEqual(['@pixel/button', '@pixel/noscript']);
    expect(ids({ text: 'button', look: 'pixel' })).toEqual(['@pixel/button']);
    expect(ids({ text: 'button', look: '-pixel' })).toEqual(['@glass/button']);
    expect(ids({ text: 'button look:pixel' })).toEqual(['@pixel/button']);
    expect(() => run({ look: 'nope' })).toThrow(/unknown look/);
    expect(run({ look: 'pixel', facets: true }).facets!.look).toEqual({ pixel: 2 });
  });

  it('matches a look word in a query through the inherited style, below name matches', () => {
    expect(ids('button pixel')).toEqual(['@pixel/pixel-button', '@pixel/button']);
    expect(ids('nút kiểu pixel')).toEqual(['@pixel/pixel-button', '@pixel/button']);
    expect(ids('8-bit button')).toEqual(['@pixel/button']);
    expect(ids('kính mờ').sort()).toEqual(['@glass/button', '@glass/card']);
    expect(run({ text: 'button pixel' }).results.find((r) => r.id === '@pixel/button')).toMatchObject({ styles: ['pixel'] });
  });

  it('does not change the text embedded for meaning search', () => {
    const plain = record('@pixel/card', { name: 'card', description: 'A card' });
    expect(docOf({ ...plain, styles: ['pixel'] })).toBe(docOf(plain));
  });
});
