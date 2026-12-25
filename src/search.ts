import { activeDir, readDataset, readIndex, type Dataset } from './store.js';
import { fold } from './text.js';
import type { CatalogRecord, Kind, Price } from './types.js';

export interface Query {
  text?: string;
  kind?: Kind;
  framework?: string;
  source?: string;
  licence?: string;
  price?: Price;
  category?: string;
  vietnamese?: boolean;
  limit?: number;
  offset?: number;
}

interface Entry { r: CatalogRecord; name: string; tags: string; body: string }

export interface Catalog {
  data: Dataset;
  entries: Entry[];
  byId: Map<string, CatalogRecord>;
}

export function buildCatalog(data: Dataset): Catalog {
  const entries = data.records.map((r) => ({
    r,
    name: fold(`${r.name} ${r.title && r.kind !== 'registry' && r.id !== r.source ? r.title : ''}`).trim(),
    tags: fold([r.category, ...(r.tags ?? []), r.source, r.attributes?.registry, r.attributes?.package].filter(Boolean).join(' ')),
    body: fold([r.description, r.title, r.attributes?.catalogNote].filter(Boolean).join(' ')),
  }));
  return { data, entries, byId: new Map(data.records.map((r) => [r.id, r])) };
}

/** Loads the data in use and reloads it when an update has replaced it. */
export function catalogLoader(dir: () => string = () => activeDir()): () => Catalog {
  let cached: { key: string; catalog: Catalog } | undefined;
  return () => {
    const from = dir();
    const key = `${from}|${readIndex(from)?.generatedAt}|${readIndex(from)?.total}`;
    if (cached?.key !== key) {
      const data = readDataset(from);
      if (!data) throw new Error(`no catalog data in ${from}`);
      cached = { key, catalog: buildCatalog(data) };
    }
    return cached.catalog;
  };
}

// Sources first among equals: they describe a whole library, and the catalog note is on them.
const rank = (e: Entry, phrase: string, words: string[]) => {
  let score = 0;
  if (e.name === phrase) score += 1000;
  else if (e.name.startsWith(phrase)) score += 500;
  else if (e.name.includes(phrase)) score += 300;
  for (const w of words) {
    if (e.name.includes(w)) score += 100;
    else if (e.tags.includes(w)) score += 20;
    else if (e.body.includes(w)) score += 5;
    else return -1;
  }
  return score + (e.r.id === e.r.source ? 3 : 0) + (e.r.description ? 1 : 0) - e.name.length / 1000;
};

export function search(catalog: Catalog, q: Query) {
  const phrase = fold(q.text ?? '').replace(/\s+/g, ' ').trim();
  const words = phrase ? phrase.split(' ') : [];
  const framework = q.framework && fold(q.framework).replace(/js$/, '').replace(/[^a-z0-9]/g, '');
  const [fwName, fwVersion] = q.framework ? (/^(.*?)[\s@]*(\d+)$/.exec(framework!)?.slice(1) ?? [framework!]) : [];
  const licence = q.licence && fold(q.licence);
  const category = q.category && fold(q.category);
  const source = q.source && fold(q.source);

  const found: { r: CatalogRecord; score: number }[] = [];
  for (const e of catalog.entries) {
    const r = e.r;
    if (q.kind && r.kind !== q.kind) continue;
    if (source && fold(r.source) !== source && fold(String(r.attributes?.registry ?? '')) !== source) continue;
    if (q.price && r.price !== q.price) continue;
    if (q.vietnamese !== undefined && r.attributes?.vietnamese !== q.vietnamese) continue;
    if (licence && !fold(r.licence ?? '').includes(licence)) continue;
    if (category && !fold(r.category ?? '').includes(category) && !r.tags?.some((t) => fold(t) === category)) continue;
    if (fwName && !r.frameworks?.some((f) => f.name.replace(/[^a-z0-9]/g, '') === fwName.replace(/[^a-z0-9]/g, '') && supports(f.range, fwVersion))) continue;
    const score = words.length ? rank(e, phrase, words) : r.id === r.source ? 1 : 0;
    if (score >= 0) found.push({ r, score });
  }
  // A font family listed in the catalog and in its provider's feed is one result.
  if (!source) {
    const dup = new Set(found.map((f) => f.r.attributes?.sameAs).filter(Boolean));
    for (let i = found.length - 1; i >= 0; i--) if (dup.has(found[i]!.r.id)) found.splice(i, 1);
  }
  found.sort((a, b) => b.score - a.score || (a.r.id < b.r.id ? -1 : 1));
  const limit = Math.min(Math.max(q.limit ?? 10, 1), 50);
  const offset = Math.max(q.offset ?? 0, 0);
  const results = found.slice(offset, offset + limit).map(({ r }) => brief(r));
  return { total: found.length, offset, results, nextOffset: offset + limit < found.length ? offset + limit : undefined };
}

/** Whether a range such as "^1.8 || ^2.0" or ">=1.6" allows a major version. Unknown range: yes. */
export function supports(range: string | undefined, major: string | undefined): boolean {
  if (!range || !major) return true;
  const want = Number(major);
  return range.split('||').some((part) => {
    const p = part.trim();
    const from = Number(/^>=?\s*v?(\d+)/.exec(p)?.[1] ?? NaN);
    if (!Number.isNaN(from)) {
      const to = /<\s*(=?)\s*v?(\d+)/.exec(p);
      return want >= from && (!to || want < Number(to[2]) || (to[1] === '=' && want === Number(to[2])));
    }
    if (/^(\*|x|workspace:|catalog:|latest)/.test(p)) return true;
    return [...p.matchAll(/(?:^|[\s^~=])v?(\d+)(?:\.[\dx*]+)*(?:-[\w.]+)?/g)].some((m) => Number(m[1]) === want);
  });
}

export function brief(r: CatalogRecord) {
  const description = r.description ?? (r.attributes?.catalogNote as string | undefined);
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    source: r.source,
    description: description && description.length > 140 ? `${description.slice(0, 139)}…` : description,
    frameworks: r.frameworks?.map((f) => (f.range ? `${f.name} ${f.range}` : f.name)),
    licence: r.licence,
    price: r.price,
    vietnamese: r.attributes?.vietnamese as boolean | undefined,
    url: r.links.page ?? r.links.docs ?? r.links.registryItem ?? r.links.repo,
    status: r.status === 'ok' ? undefined : r.status,
  };
}

const count = (values: (string | undefined)[], top: number) => {
  const map = new Map<string, number>();
  for (const v of values) if (v) map.set(v, (map.get(v) ?? 0) + 1);
  return Object.fromEntries([...map].sort((a, b) => b[1] - a[1]).slice(0, top));
};

export function listSources(catalog: Catalog, { text, limit = 20, offset = 0 }: { text?: string; limit?: number; offset?: number }) {
  const items = new Map<string, number>();
  for (const r of catalog.data.records) if (r.id !== r.source) items.set(r.source, (items.get(r.source) ?? 0) + 1);
  const needle = text && fold(text);
  const all = catalog.data.records
    .filter((r) => r.id === r.source && (!needle || fold(`${r.id} ${r.name} ${r.category}`).includes(needle)))
    .map((r) => ({ id: r.id, name: r.name, kind: r.kind, group: r.category, items: items.get(r.id) ?? 0, status: r.status }))
    .sort((a, b) => b.items - a.items || (a.id < b.id ? -1 : 1));
  const records = catalog.data.records;
  const size = Math.min(Math.max(limit, 1), 100);
  return {
    total: all.length,
    sources: all.slice(offset, offset + size),
    nextOffset: offset + size < all.length ? offset + size : undefined,
    facets: offset ? undefined : {
      kind: count(records.map((r) => r.kind), 20),
      framework: count(records.flatMap((r) => r.frameworks?.map((f) => f.name) ?? []), 15),
      licence: count(records.map((r) => r.licence), 12),
      price: count(records.map((r) => r.price), 3),
      category: count(records.map((r) => r.category), 25),
    },
  };
}

export function status(catalog: Catalog, { limit = 15 }: { limit?: number } = {}) {
  const { index, records, dir } = catalog.data;
  const bad = Object.entries(index.jobs).filter(([, j]) => j.status !== 'ok');
  const sources = records.filter((r) => r.id === r.source);
  const tally = (values: string[]) => count(values, 10);
  return {
    records: index.total,
    byKind: index.counts,
    generatedAt: index.generatedAt,
    ageHours: Math.round((Date.now() - Date.parse(index.generatedAt)) / 36e5 * 10) / 10,
    dataDir: dir,
    sources: { total: sources.length, ...tally(sources.map((r) => r.status)) },
    jobs: { total: Object.keys(index.jobs).length, ...tally(Object.values(index.jobs).map((j) => j.status)) },
    failed: bad.slice(0, limit).map(([job, j]) => ({ job, status: j.status, reason: j.reason?.slice(0, 140) })),
    moreFailed: Math.max(bad.length - limit, 0) || undefined,
  };
}
