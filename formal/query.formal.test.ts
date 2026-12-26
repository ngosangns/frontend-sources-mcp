// Property tests for query parsing, SQL-free binding, range support and the search calculations:
// filters, facets, paging, grouping and bad input. Run with `npm run formal`.
import fc from 'fast-check';
import * as semver from 'semver';
import { describe, expect, it } from 'vitest';
import { fold } from '../src/text.js';
import { conjuncts, meantText, parseQuery, QueryError } from '../src/query.js';
import { buildCatalog, listSources, search, status, supports, type Query } from '../src/search.js';
import type { CatalogRecord, Framework, Kind, Price } from '../src/types.js';

const at = '2026-01-01T00:00:00.000Z';
const rec = (id: string, over: Partial<CatalogRecord> = {}): CatalogRecord => ({
  id, name: id.split('/').pop()!, kind: 'component', source: 's', links: {}, status: 'ok', fetchedAt: at,
  provenance: { adapter: 'x', job: 'items:s' }, ...over,
});

describe('parseQuery properties', () => {
  const frags = ['table', 'grid', 'card', '"data table"', '"unclosed', 'OR', 'AND', 'NOT', '-', '(', ')', 'name:', 'name:x', 'dep:@a/b', 'kind:font', 'drag*', '*x', ' ', ' OR ', '(', ')', '"', '  ', 'Giá', 'bảng', '\\', ';', "'", '--', 'name:"a b"', 'OR OR'];
  const textArb = fc.array(fc.constantFrom(...frags), { maxLength: 14 }).map((a) => a.join(' '));

  it('either parses a tree or throws QueryError, never another error', () => {
    fc.assert(
      fc.property(textArb, fc.string({ maxLength: 40 }), (a, b) => {
        for (const text of [a, b, `${a}${b}`]) {
          try {
            const tree = parseQuery(text);
            if (tree === undefined) continue;
            const parts = conjuncts(tree);
            expect(Array.isArray(parts)).toBe(true);
            expect(typeof meantText(tree)).toBe('string');
            // Depth and term limits keep the tree small.
            const walk = (node: ReturnType<typeof parseQuery>, depth: number): number => {
              if (!node || node.type === 'term' || node.type === 'not') return node?.type === 'term' ? 1 : walk(node?.item, depth + 1);
              expect(depth).toBeLessThanOrEqual(8);
              return node.items.reduce((n, x) => n + walk(x, depth + 1), 0);
            };
            expect(walk(tree, 0)).toBeLessThanOrEqual(32);
          } catch (e) {
            expect(e).toBeInstanceOf(QueryError);
          }
        }
      }),
      { numRuns: 400 },
    );
  });

  it('names the documented mistakes and accepts request-like punctuation as plain text', () => {
    const wrong: [string, RegExp][] = [
      ['"data', /unclosed quote/], ['(table', /missing "\)"/], ['table)', /unexpected "\)"/], ['()', /empty parentheses/],
      ['table OR', /both sides/], ['OR table', /both sides/], ['a OR OR b', /both sides/], ['- OR x', /both sides/],
      ['name:', /has no value/], ['name:""', /has no value/], ['nope:x', /unknown field/], ['a*b', /only works at the end/],
      ['*', /only works at the end/], ['a*', /at least 2 letters/], ['(((((((((x)))))))))', /nested parentheses/],
      [Array.from({ length: 33 }, () => 'w').join(' '), /too many words/],
    ];
    for (const [text, re] of wrong) {
      expect(() => parseQuery(text), text).toThrow(QueryError);
      try {
        parseQuery(text);
      } catch (e) {
        expect((e as Error).message, text).toMatch(re);
      }
    }
    for (const text of ['https://ui.shadcn.com', 'date - time', 'a-b-c', 'Bảng dữ liệu', 'tag:table baz', '- -', '--', 'a AND b', 'a | b', 'a & b', 'NOT x']) {
      expect(() => parseQuery(text), text).not.toThrow();
    }
  });

  it('meantText keeps only bare words, not exclusions or field terms; conjuncts flattens AND', () => {
    fc.assert(
      fc.property(textArb, (text) => {
        let tree;
        try {
          tree = parseQuery(text);
        } catch {
          return;
        }
        const meant = meantText(tree);
        // Independent reading of the documented rule: bare words only, no exclusions, no field terms.
        const expectedMeant = (node: NonNullable<typeof tree>): string => {
          if (node.type === 'not') return '';
          if (node.type === 'term') return node.field ? '' : node.raw;
          return node.items.map(expectedMeant).filter(Boolean).join(' ');
        };
        expect(meant).toBe(tree ? expectedMeant(tree) : '');
        for (const node of conjuncts(tree)) expect(node.type).not.toBe('and');
        if (tree && tree.type === 'and') expect(conjuncts(tree).length).toBeGreaterThanOrEqual(tree.items.length);
      }),
      { numRuns: 300 },
    );
    expect(meantText(parseQuery('"data table" -react name:x grid OR list'))).toBe('data table grid list');
  });
});

describe('supports properties', () => {
  const majorArb = fc.integer({ min: 0, max: 5 });
  const opArb = fc.constantFrom('', '^', '~', '>=', '>', '<=', '<', '=');
  const partial = fc.tuple(majorArb, fc.constantFrom('', '.0', '.5', '.2.3'));
  const partArb = fc.tuple(opArb, partial).map(([op, [maj, rest]]) => `${op}${maj}${rest}`);
  const rangeArb = fc.array(partArb, { minLength: 1, maxLength: 2 }).map((parts) => parts.join(fc.sample(fc.constantFrom(' '), 1)[0] === ' ' ? ' ' : ' || '));

  it('agrees with semver for every comparator range, including upper-bound-only ranges', () => {
    fc.assert(
      fc.property(partArb, majorArb, (range, major) => {
        const r = semver.validRange(range);
        if (r === null) return;
        const expected = semver.intersects(new semver.Range(range), new semver.Range(`>=${major}.0.0 <${major + 1}.0.0`));
        expect(supports(range, String(major)), `${range} allows major ${major}`).toBe(expected);
      }),
      { numRuns: 400 },
    );
    for (const [range, major, want] of [
      ['<2', '0', true], ['<2', '1', true], ['<2', '2', false],
      ['<=1', '0', true], ['<=1', '1', true], ['<=1', '2', false],
      ['>16', '16', false], ['>16', '17', true], ['>16', '20', true],
      ['>=16 <17', '16', true], ['>=16 <17', '17', false],
      ['^1.8 || ^2.0', '2', true], ['^1.8 || ^2.0', '3', false],
      ['~1.2', '1', true], ['~1.2', '2', false],
      ['1.x', '1', true], ['1.x', '2', false],
      ['1.0.0 - 2.0.0', '2', true], ['1.0.0 - 2.0.0', '3', false],
      ['=1.2.3', '1', true], ['=1.2.3', '2', false],
    ] as const) {
      expect(supports(range, major), `${range} -> ${major}`).toBe(want);
    }
    for (const wild of ['*', 'x', 'workspace:*', 'catalog:', 'latest']) {
      expect(supports(wild, '9'), wild).toBe(true);
    }
    expect(supports(undefined, '2')).toBe(true);
    expect(supports('^1.2', undefined)).toBe(true);
  });
});

// ---- search dataset ----

const frameworksList: Framework[][] = [
  [],
  [{ name: 'react' }],
  [{ name: 'react', range: '^18' }],
  [{ name: 'solid', range: '^1' }],
  [{ name: 'solid', range: '^2' }],
  [{ name: 'solid', range: '^1 || ^2' }],
  [{ name: 'vue', range: '>=3' }],
  [{ name: 'react', range: '<17' }],
];
const names = ['table', 'card', 'button', 'modal', 'chart'];
const kinds: Kind[] = ['component', 'block', 'font', 'library', 'tool'];
const prices: (Price | undefined)[] = ['free', 'freemium', 'paid', undefined];
const descriptions = [
  'A data table with draggable columns and pagination',
  'Simple pricing card for a landing page',
  'Accessible button with an icon slot',
  'Modal dialog with focus trap and close button',
  'Line chart drawn on canvas with tooltip',
];

const records: CatalogRecord[] = Array.from({ length: 24 }, (_, i) => {
  const kind = kinds[i % kinds.length]!;
  const name = `${names[i % names.length]}${i % 4 === 0 ? '' : `-${i}`}`;
  const attrs: Record<string, unknown> = {
    registry: `@r${i % 3}`,
    dependencies: i % 4 === 0 ? ['framer-motion@^11', '@scope/ui'] : i % 4 === 1 ? ['motion'] : [],
    peerDependencies: i % 3 === 0 ? { react: '^18' } : {},
  };
  if (i % 5 !== 0) attrs.stars = (i * 37) % 1000;
  if (i % 6 === 0) attrs.pushedAt = `2025-0${(i % 9) + 1}-1${i % 10}T00:00:00Z`;
  else if (i % 6 === 1) attrs.lastModified = `2024-0${(i % 9) + 1}-05`;
  if (kind === 'font') Object.assign(attrs, { weights: i % 2 ? [400, 700] : [300], styles: i % 3 ? ['normal'] : ['normal', 'italic'], axes: i % 2 ? [{ tag: 'wght' }] : [{ tag: 'opsz' }], vietnamese: i % 2 === 0 });
  return rec(`r/${name}-${i}`, {
    name,
    description: descriptions[i % descriptions.length],
    kind,
    source: `s${i % 4}`,
    category: i % 2 ? 'marketing' : 'data',
    tags: [i % 3 ? 'table' : 'form', `tag${i % 2}`],
    frameworks: frameworksList[i % frameworksList.length],
    links: { page: i % 2 ? `https://r.example/${i}` : undefined },
    images: i % 3 === 0 ? [{ url: `https://r.example/${i}.png`, type: 'preview' }] : undefined,
    licence: i % 3 === 0 ? 'MIT' : i % 3 === 1 ? 'Apache-2.0' : undefined,
    price: prices[i % prices.length],
    attributes: attrs,
  });
});
const catalog = buildCatalog({ dir: '', records, index: { schemaVersion: 1, generatedAt: at, total: records.length, counts: {}, files: [], jobs: {} } });

const depUsed = (r: CatalogRecord): string[] => {
  const a = r.attributes ?? {};
  const deps = [...(Array.isArray(a.dependencies) ? (a.dependencies as unknown[]).filter((d): d is string => typeof d === 'string') : []), ...Object.keys((a.peerDependencies as object) ?? {})];
  return deps.map((d) => fold(d.replace(/(.)@[^@/]*$/, '$1')));
};
const frameworkOk = (r: CatalogRecord, value: string): boolean => {
  const fw = fold(value).replace(/js$/, '').replace(/[^a-z0-9]/g, '');
  const m = /^(.*?[a-z])(\d+)$/.exec(fw);
  const name = m ? m[1]! : fw;
  const major = m ? Number(m[2]) : undefined;
  if (!name) return false;
  return (r.frameworks ?? []).some((f) => {
    if (f.name.replace(/[^a-z0-9]/g, '') !== name) return false;
    if (major === undefined) return true;
    return !f.range || semver.intersects(new semver.Range(f.range), new semver.Range(`>=${major}.0.0 <${major + 1}.0.0`));
  });
};
const list = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const matches = (r: CatalogRecord, q: Query): boolean => {
  const a = r.attributes ?? {};
  const check = (value: string | string[] | undefined, test: (v: string) => boolean, norm: (v: string) => string = fold) => {
    const yes: string[] = [];
    const no: string[] = [];
    for (const raw of list(value)) {
      const out = raw.startsWith('-');
      const v = norm(out ? raw.slice(1) : raw);
      if (v) (out ? no : yes).push(v);
    }
    if (yes.length && !yes.some(test)) return false;
    return !no.some(test);
  };
  const kind = (v: string) => v;
  if (!check(q.kind, (v) => r.kind === v, kind)) return false;
  if (!check(q.framework, (v) => frameworkOk(r, v))) return false;
  const sourceTest = (v: string) => fold(r.source) === v || (a.registry !== undefined && fold(String(a.registry)) === v);
  if (!check(q.source, sourceTest)) return false;
  if (!check(q.licence, (v) => fold(r.licence ?? '').includes(v))) return false;
  const categoryTest = (v: string) => fold(r.category ?? '').includes(v) || (r.tags ?? []).some((t) => fold(t) === v);
  if (!check(q.category, categoryTest)) return false;
  const used = depUsed(r);
  if (!check(q.dependency, (v) => used.includes(v))) return false;
  if (q.price && r.price !== q.price) return false;
  if (q.vietnamese !== undefined && (a.vietnamese === undefined ? null : a.vietnamese ? 1 : 0) !== (q.vietnamese ? 1 : 0)) return false;
  if (q.hasImage !== undefined && Boolean(r.images?.[0]?.url) !== q.hasImage) return false;
  if (q.hasPage !== undefined && Boolean(r.links.page) !== q.hasPage) return false;
  if (q.minStars !== undefined && !(typeof a.stars === 'number' && a.stars >= q.minStars)) return false;
  const updated = ((a.pushedAt ?? (a.latestRelease as { publishedAt?: string } | undefined)?.publishedAt ?? a.lastModified) as string | undefined)?.slice(0, 10);
  if (q.updatedSince !== undefined && !(updated !== undefined && updated >= q.updatedSince)) return false;
  for (const w of list(q.weight as number | number[] | undefined)) {
    const v = typeof w === 'number' ? w : Number(w);
    if (!Array.isArray(a.weights) || !(a.weights as number[]).includes(Math.trunc(v))) return false;
  }
  if (q.style && !(Array.isArray(a.styles) && (a.styles as string[]).includes(q.style))) return false;
  for (const axis of list(q.axis)) {
    if (!Array.isArray(a.axes) || !(a.axes as { tag?: string }[]).some((x) => fold(String(x.tag ?? '')) === fold(axis))) return false;
  }
  return true;
};

describe('search filter properties', () => {
  const filterArb = fc.record({
    kind: fc.option(fc.array(fc.constantFrom('component', '-font', 'block', 'tool'), { minLength: 1, maxLength: 3 }), { nil: undefined }),
    framework: fc.option(fc.array(fc.constantFrom('react', 'solid 1', 'solid 2', 'react 18', 'react 16', 'vue 3', '-vue'), { minLength: 1, maxLength: 2 }), { nil: undefined }),
    source: fc.option(fc.array(fc.constantFrom('s0', '@r1', '-s2'), { minLength: 1, maxLength: 2 }), { nil: undefined }),
    licence: fc.option(fc.array(fc.constantFrom('mit', 'apache', '-mit'), { minLength: 1, maxLength: 2 }), { nil: undefined }),
    category: fc.option(fc.constantFrom('marketing', 'data', '-marketing'), { nil: undefined }),
    dependency: fc.option(fc.array(fc.constantFrom('framer-motion', 'motion', '-motion', '@scope/ui'), { minLength: 1, maxLength: 2 }), { nil: undefined }),
    price: fc.option(fc.constantFrom('free', 'paid', 'freemium'), { nil: undefined }),
    vietnamese: fc.option(fc.boolean(), { nil: undefined }),
    hasImage: fc.option(fc.boolean(), { nil: undefined }),
    hasPage: fc.option(fc.boolean(), { nil: undefined }),
    minStars: fc.option(fc.constantFrom(0, 100, 500, 99999), { nil: undefined }),
    updatedSince: fc.option(fc.constantFrom('2024-01-01', '2025-01', '2025-06-15', '2030-01-01'), { nil: undefined }),
    weight: fc.option(fc.constantFrom(400, 700, 300), { nil: undefined }),
    style: fc.option(fc.constantFrom('normal', 'italic'), { nil: undefined }),
    axis: fc.option(fc.constantFrom('wght', 'opsz', '-wght'), { nil: undefined }),
  });

  it('returns exactly the records matching every filter and the matching total, with valid briefs', () => {
    fc.assert(
      fc.property(filterArb, (q) => {
        const out = search(catalog, { ...q, limit: 50 } as Query);
        expect(out.loosened).toBeUndefined();
        const expected = records.filter((r) => matches(r, q as Query)).map((r) => r.id).sort();
        expect(out.results.map((r) => r.id).sort()).toEqual(expected);
        expect(out.total).toBe(expected.length);
        for (const r of out.results) {
          if (r.description) expect(r.description.length).toBeLessThanOrEqual(140);
          expect(catalog.get(r.id)).toBeDefined();
        }
      }),
      { numRuns: 200 },
    );
  });

  it('refuses bad input with QueryError instead of SQL errors', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string({ maxLength: 80 }), fc.constantFrom(...['"a', '(a', 'a)', 'name:bad', 'kind:nope', 'updatedSince:2026-13-01', 'a OR', '--'])),
        fc.constantFrom('2026-99-01', 'not-a-date', '2026-02-31x'),
        (text, date) => {
          for (const q of [{ text }, { updatedSince: date }, { kind: 'nope' as Kind }]) {
            try {
              const out = search(catalog, q as Query);
              expect(out.total).toBeGreaterThanOrEqual(0);
              expect(out.results.length).toBeLessThanOrEqual(50);
              for (const r of out.results) expect(catalog.get(r.id)).toBeDefined();
              expect(out.loosened === undefined || typeof out.loosened.note === 'string').toBe(true);
            } catch (e) {
              expect(e).toBeInstanceOf(QueryError);
            }
          }
        },
      ),
      { numRuns: 250 },
    );
    expect(() => search(catalog, { similar: 'r/missing' })).toThrow(QueryError);
    expect(() => search(catalog, { text: 'table', similar: 'r/table-0' })).toThrow(QueryError);
    expect(() => search(catalog, { framework: 'solid 2', kind: 'nope' })).toThrow(QueryError);
  });

  it('paging walks every result once in the same order as one page', () => {
    fc.assert(
      fc.property(
        filterArb,
        fc.constantFrom('table', 'card', 'button', 'chart', 'data', 'drag*', 'name:table', ''),
        fc.integer({ min: 1, max: 7 }),
        (q, text, limit) => {
          const query = { ...q, ...(text ? { text } : {}), limit } as Query;
          const all = search(catalog, { ...query, limit: 50 }).results.map((r) => r.id);
          if (all.length > 50) return;
          const walked: string[] = [];
          let offset: number | undefined = 0;
          for (let guard = 0; guard < 60 && offset !== undefined; guard++) {
            const page = search(catalog, { ...query, offset });
            expect(page.results.length).toBeLessThanOrEqual(limit);
            walked.push(...page.results.map((r) => r.id));
            if (page.nextOffset !== undefined) expect(page.nextOffset).toBe(offset + limit);
            offset = page.nextOffset;
          }
          expect(offset).toBeUndefined();
          expect(walked).toEqual(all);
          expect(new Set(walked).size).toBe(walked.length);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('facets count the same matching records by kind, framework, source and licence', () => {
    fc.assert(
      fc.property(
        filterArb,
        fc.constantFrom('table', 'card', 'data'),
        (q, text) => {
          const out = search(catalog, { ...q, text, facets: true, limit: 50 } as Query);
          const expected = records.filter((r) => matches(r, q as Query) && search(catalog, { ...q, text, limit: 50 } as Query).results.some((x) => x.id === r.id));
          for (const [facet, values] of Object.entries(out.facets ?? {})) {
            for (const [key, n] of Object.entries(values)) {
              let count = 0;
              for (const r of expected) {
                if (facet === 'kind') count += r.kind === key ? 1 : 0;
                else if (facet === 'framework') count += (r.frameworks ?? []).some((f) => f.name.replace(/[^a-z0-9]/g, '') === key) ? 1 : 0;
                else if (facet === 'source') count += (r.attributes?.registry ?? r.source) === key ? 1 : 0;
                else if (facet === 'licence') count += (r.licence ?? '') === key ? 1 : 0;
              }
              expect(n, `${facet}:${key}`).toBe(count);
            }
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe('dedupe, grouping and listing properties', () => {
  const desc = 'A long enough description for a mirrored widget component';
  const gRecords: CatalogRecord[] = [
    rec('@a/widget', { name: 'Widget', description: desc, attributes: { registry: '@a' }, source: 'a' }),
    rec('@b/widget', { name: 'Widget', description: desc, attributes: { registry: '@b' }, source: 'b' }),
    rec('@c/widget', { name: 'Widget', description: desc, attributes: { registry: '@c' }, source: 'c' }),
    rec('@a/panel', { name: 'Panel', description: 'Another unique panel description for testing grouping', attributes: { registry: '@a' }, source: 'a' }),
    rec('@b/panel', { name: 'Panel', description: 'Another unique panel description for testing grouping', attributes: { registry: '@b' }, source: 'b' }),
    rec('cat/inter', { name: 'Inter', kind: 'font', source: 'cat', attributes: { sameAs: 'google/inter', vietnamese: true } }),
    rec('google/inter', { name: 'Inter', kind: 'font', source: 'google', attributes: { vietnamese: true } }),
  ];
  const gCatalog = buildCatalog({ dir: '', records: gRecords, index: { schemaVersion: 1, generatedAt: at, total: gRecords.length, counts: {}, files: [], jobs: {} } });

  it('groups copies by their duplicate key: one shown, the rest listed in alsoIn, total and paging count each group once', () => {
    const flat = search(gCatalog, { text: 'widget', limit: 50, mode: 'text' });
    expect(flat.total).toBe(3);
    const grouped = search(gCatalog, { text: 'widget', limit: 50, group: true, mode: 'text' });
    expect(grouped.results).toHaveLength(1);
    expect(grouped.total).toBe(1);
    expect(grouped.results[0]!.copies).toBe(2);
    expect(grouped.results[0]!.alsoIn).toHaveLength(2);
    expect(grouped.nextOffset).toBeUndefined();
    const both = search(gCatalog, { text: 'widget OR panel', limit: 1, group: true, mode: 'text' });
    expect(both.results).toHaveLength(1);
    expect(both.total).toBe(2);
    expect(both.nextOffset).toBe(1);
    const second = search(gCatalog, { text: 'widget OR panel', limit: 1, group: true, mode: 'text', offset: 1 });
    expect(second.results).toHaveLength(1);
    expect(second.results[0]!.id).not.toBe(both.results[0]!.id);
    expect(second.nextOffset).toBeUndefined();
    // Without grouping the same query shows every copy.
    expect(search(gCatalog, { text: 'widget OR panel', limit: 50, mode: 'text' }).total).toBe(5);
  });

  it('a font listed in the catalog and in its provider feed is one result unless a source is asked for', () => {
    expect(search(gCatalog, { text: 'inter', limit: 50, mode: 'text' }).results.map((r) => r.id)).toEqual(['cat/inter']);
    expect(search(gCatalog, { text: 'inter', source: 'google', limit: 50, mode: 'text' }).results.map((r) => r.id)).toEqual(['google/inter']);
  });

  it('listSources filters, pages and returns facets only on the first page; status counts jobs and failed sources', () => {
    const sources = ['a', 'b', 'c', 'd'];
    const sRecords = sources.map((id) => rec(id, { name: `Source ${id}`, kind: 'library', source: id, category: id === 'a' ? 'font' : 'ui', status: id === 'c' ? 'blocked' : 'ok' }));
    sRecords.push(rec('a/item', { source: 'a' }));
    sRecords.push(rec('b/item', { source: 'b' }));
    const c = buildCatalog({
      dir: '/tmp/x',
      records: sRecords,
      index: { schemaVersion: 1, generatedAt: at, total: sRecords.length, counts: { library: 4, component: 2 }, files: [], jobs: { j1: { source: 'a', status: 'ok', fetchedAt: at, count: 2 }, j2: { source: 'c', status: 'blocked', reason: 'HTTP 403', fetchedAt: at, count: 1 } } },
    });
    const all = listSources(c, { limit: 2 });
    expect(all.total).toBe(4);
    expect(all.sources).toHaveLength(2);
    expect(all.nextOffset).toBe(2);
    expect(all.facets?.kind).toEqual({ library: 4, component: 2 });
    const second = listSources(c, { limit: 2, offset: 2 });
    expect(second.facets).toBeUndefined();
    expect(listSources(c, { text: 'font' }).sources.map((s) => s.id)).toEqual(['a']);
    expect(listSources(c, { text: 'SOURCE C' }).sources.map((s) => s.id)).toEqual(['c']);
    const st = status(c, { limit: 5 });
    expect(st.records).toBe(6);
    expect(st.sources.total).toBe(4);
    expect(st.failed).toEqual([{ job: 'j2', status: 'blocked', reason: 'HTTP 403' }]);
    expect(status(c, { limit: 0 }).moreFailed).toBe(1);
    expect(status(c, { limit: 5 }).moreFailed).toBeUndefined();
  });
});
