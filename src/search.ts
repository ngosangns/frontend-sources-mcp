import { DatabaseSync } from 'node:sqlite';
import { expand } from './dictionary.js';
import { ensureDb, fill, type SourceRow } from './db.js';
import { activeDir, readIndex, type Dataset } from './store.js';
import { fold } from './text.js';
import type { CatalogRecord, Framework, Index, Kind, Price } from './types.js';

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

export interface Catalog {
  db: DatabaseSync;
  dir: string;
  index: Index;
  get(id: string): (CatalogRecord & { sourceImage?: string }) | undefined;
}

const meta = <T>(db: DatabaseSync, key: string) => JSON.parse(String(db.prepare('SELECT value FROM meta WHERE key = ?').get(key)!.value)) as T;

/** The image of the registry, else of the source, that stands in for an item without one. */
const SOURCE_IMAGE = `(CASE WHEN m.image IS NULL THEN coalesce(
  (SELECT url FROM images WHERE owner = m.registry),
  (SELECT url FROM images WHERE owner = 'source:' || m.source AND NOT (m.source = 'shadcn-registry-directory' AND m.registry IS NOT NULL))) END)`;

function open(db: DatabaseSync, dir: string): Catalog {
  db.function('fw_ok', (json, name, major) =>
    (JSON.parse(String(json)) as Framework[]).some((f) => f.name.replace(/[^a-z0-9]/g, '') === name && supports(f.range, String(major))) ? 1 : 0);
  return {
    db,
    dir,
    index: meta<Index>(db, 'index'),
    get(id) {
      const row = db.prepare('SELECT json FROM records WHERE id = ?').get(id);
      if (!row) return undefined;
      const record = JSON.parse(String(row.json)) as CatalogRecord;
      const extra = db.prepare(`SELECT ${SOURCE_IMAGE} AS image FROM search m WHERE m.id = ?`).get(id);
      return extra?.image ? { ...record, sourceImage: String(extra.image) } : record;
    },
  };
}

/** A catalog held in memory, for tests and small sets. */
export function buildCatalog(data: Dataset): Catalog {
  const db = new DatabaseSync(':memory:');
  fill(db, [data.records], data.index);
  return open(db, data.dir);
}

/** Opens the database of the data in use, building it first if the data changed. */
export function catalogLoader(dir: () => string = () => activeDir()): () => Promise<Catalog> {
  let cached: { key: string; catalog: Promise<Catalog> } | undefined;
  return () => {
    const from = dir();
    const index = readIndex(from);
    const key = `${from}|${index?.generatedAt}|${index?.total}`;
    if (cached?.key !== key) {
      const catalog = ensureDb(from).then((path) => open(new DatabaseSync(path, { readOnly: true }), from));
      cached = { key, catalog };
      // A failed build is tried again on the next call.
      catalog.catch(() => (cached = undefined));
    }
    return cached.catalog;
  };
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

export function search(catalog: Catalog, q: Query) {
  const params: Record<string, string | number> = {};
  const names = new Map<string, string>();
  const p = (value: string | number) => {
    let name = names.get(`${typeof value}:${value}`);
    if (!name) {
      name = `$p${names.size}`;
      names.set(`${typeof value}:${value}`, name);
      params[name] = value;
    }
    return name;
  };
  const max = (parts: string[]) => (parts.length > 1 ? `max(${parts.join(',')})` : parts[0]!);
  const where: string[] = [];

  const groups = expand(q.text ?? '');
  const scores: string[] = [];
  for (const group of groups) {
    const matches = group.map((words) => words.map((w) => `(instr(name,${p(w)}) OR instr(tagtext,${p(w)}) OR instr(body,${p(w)}))`).join(' AND '));
    where.push(`(${matches.map((m) => `(${m})`).join(' OR ')})`);
    scores.push(max(group.map((words, n) => `(CASE WHEN ${matches[n]} THEN ${words.map((w) => `(CASE WHEN instr(name,${p(w)}) THEN 100 WHEN instr(tagtext,${p(w)}) THEN 20 ELSE 5 END)`).join('+')} ELSE 0 END)`)));
  }
  if (groups.length) {
    // What was typed, and the whole query put into English, both count as the phrase.
    const phrases = [...new Set([groups.map((g) => g[0]!.join(' ')).join(' '), groups.map((g) => (g[1] ?? g[0]!).join(' ')).join(' ')])];
    const any = (test: (ph: string) => string) => phrases.map((ph) => test(p(ph))).join(' OR ');
    scores.push(`(CASE WHEN ${any((ph) => `name = ${ph}`)} THEN 1000 WHEN ${any((ph) => `instr(name,${ph}) = 1`)} THEN 500 WHEN ${any((ph) => `instr(name,${ph})`)} THEN 300 ELSE 0 END)`);
    // Sources first among equals: they describe a whole library, and the catalog note is on them.
    scores.push('3*own + described - length(name)/1000.0');
  } else scores.push('own');

  const source = q.source && fold(q.source);
  if (q.kind) where.push(`kind = ${p(q.kind)}`);
  if (source) where.push(`(sourcef = ${p(source)} OR registryf = ${p(source)})`);
  if (q.price) where.push(`price = ${p(q.price)}`);
  if (q.vietnamese !== undefined) where.push(`vn = ${p(q.vietnamese ? 1 : 0)}`);
  if (q.licence) where.push(`instr(licence, ${p(fold(q.licence))})`);
  if (q.category) {
    const category = p(fold(q.category));
    where.push(`(instr(category, ${category}) OR instr(tags, char(10) || ${category} || char(10)))`);
  }
  if (q.framework) {
    const framework = fold(q.framework).replace(/js$/, '').replace(/[^a-z0-9]/g, '');
    const [, name = framework, major] = /^(.*?[a-z])(\d+)$/.exec(framework) ?? [];
    where.push(`instr(fwnames, ${p(`|${name}|`)})`);
    if (major) where.push(`(fw IS NULL OR fw_ok(fw, ${p(name)}, ${p(Number(major))}))`);
  }

  const limit = Math.min(Math.max(q.limit ?? 10, 1), 50);
  const offset = Math.max(Math.trunc(q.offset ?? 0), 0);
  // A font family listed in the catalog and in its provider's feed is one result.
  const sql = `WITH hits AS MATERIALIZED (SELECT rowid AS n, id, sameas, ${scores.join(' + ')} AS score FROM search ${where.length ? `WHERE ${where.join(' AND ')}` : ''}),
    kept AS (SELECT n, id, score FROM hits ${source ? '' : 'WHERE id NOT IN (SELECT sameas FROM hits WHERE sameas IS NOT NULL)'})
    SELECT id, (SELECT count(*) FROM kept) AS total FROM kept ORDER BY score DESC, id`;
  const rows = catalog.db.prepare(`${sql} LIMIT ${limit} OFFSET ${offset}`).all(params);
  const total = rows.length ? Number(rows[0]!.total) : offset ? Number(catalog.db.prepare(`${sql} LIMIT 1`).all(params)[0]?.total ?? 0) : 0;
  const results = rows.map((row) => brief(catalog.get(String(row.id))!));
  return { total, offset, results, nextOffset: offset + limit < total ? offset + limit : undefined };
}

export function brief(r: CatalogRecord & { sourceImage?: string }) {
  const description = r.description ?? (r.attributes?.catalogNote as string | undefined);
  const url = r.links.page ?? r.links.docs ?? r.links.repo;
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
    url,
    // Raw registry JSON, not a page for people.
    registry: r.links.registryItem,
    image: r.images?.[0]?.url,
    sourceImage: r.sourceImage,
    status: r.status === 'ok' ? undefined : r.status,
  };
}

export function listSources(catalog: Catalog, { text, limit = 20, offset = 0 }: { text?: string; limit?: number; offset?: number }) {
  const needle = text && fold(text);
  const all = meta<SourceRow[]>(catalog.db, 'sources').filter((s) => !needle || fold(`${s.id} ${s.name} ${s.group}`).includes(needle));
  const size = Math.min(Math.max(limit, 1), 100);
  return {
    total: all.length,
    sources: all.slice(offset, offset + size),
    nextOffset: offset + size < all.length ? offset + size : undefined,
    facets: offset ? undefined : meta<Record<string, Record<string, number>>>(catalog.db, 'facets'),
  };
}

export function status(catalog: Catalog, { limit = 15 }: { limit?: number } = {}) {
  const { index, dir } = catalog;
  const jobs = Object.values(index.jobs);
  const bad = Object.entries(index.jobs).filter(([, j]) => j.status !== 'ok');
  const statuses = meta<Record<string, number>>(catalog.db, 'statuses');
  const tally: Record<string, number> = {};
  for (const j of jobs) tally[j.status] = (tally[j.status] ?? 0) + 1;
  return {
    records: index.total,
    byKind: index.counts,
    generatedAt: index.generatedAt,
    ageHours: Math.round((Date.now() - Date.parse(index.generatedAt)) / 36e5 * 10) / 10,
    dataDir: dir,
    sources: { total: Object.values(statuses).reduce((a, b) => a + b, 0), ...statuses },
    jobs: { total: jobs.length, ...tally },
    failed: bad.slice(0, limit).map(([job, j]) => ({ job, status: j.status, reason: j.reason?.slice(0, 140) })),
    moreFailed: Math.max(bad.length - limit, 0) || undefined,
  };
}
