import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { intersects, Range, validRange } from 'semver';
import { correct, synonyms, STOPWORDS } from './correct.js';
import { expand, restore, type Group } from './dictionary.js';
import { ensureDb, fill, type SourceRow } from './db.js';
import { conjuncts, parseQuery, QueryError, type Node, type Term } from './query.js';
import { activeDir, readIndex, type Dataset } from './store.js';
import { STYLES, sortStyles, type Style } from './styles.js';
import { fold, words } from './text.js';
import type { VectorIndex } from './vectors.js';
import { sortOffers } from './offers.js';
import { KINDS, OFFER_TYPES, type CatalogRecord, type Framework, type Index, type Offer, type Price } from './types.js';
import { USES } from './uses.js';

export { QueryError };

export const SORTS = ['relevance', 'stars', 'updated', 'name'] as const;
export const MODES = ['both', 'text', 'meaning'] as const;
export type Mode = (typeof MODES)[number];

type Many = string | string[];

/** In the lists, a value starting with "-" excludes. */
export interface Query {
  text?: string;
  kind?: Many;
  framework?: Many;
  source?: Many;
  licence?: Many;
  price?: Price;
  category?: Many;
  /** Looks, from the closed list of styles: pixel, retro-os, terminal, ... */
  look?: Many;
  /** What the provider has besides its items: docs, mcp, skill, ... */
  offer?: Many;
  /** What a tool is for: palette, mockup, ... */
  does?: Many;
  vietnamese?: boolean;
  dependency?: Many;
  hasImage?: boolean;
  hasPage?: boolean;
  minStars?: number;
  updatedSince?: string;
  weight?: number | number[];
  style?: 'normal' | 'italic';
  axis?: Many;
  sort?: (typeof SORTS)[number];
  facets?: boolean;
  group?: boolean;
  /** Id of a record to find others like. */
  similar?: string;
  mode?: Mode;
  limit?: number;
  offset?: number;
}

export interface Catalog {
  db: DatabaseSync;
  dir: string;
  index: Index;
  get(id: string): (CatalogRecord & { sourceImage?: string }) | undefined;
}

/** What meaning search adds: the query as a vector and the vectors of the records. */
export interface Meaning { vector: Float32Array | Int8Array; store: VectorIndex }

const meta = <T>(db: DatabaseSync, key: string) => JSON.parse(String(db.prepare('SELECT value FROM meta WHERE key = ?').get(key)!.value)) as T;

/** The image of the registry, else of the source, that stands in for an item without one. */
const SOURCE_IMAGE = `(CASE WHEN m.image IS NULL THEN coalesce(
  (SELECT url FROM images WHERE owner = m.registry),
  (SELECT url FROM images WHERE owner = 'source:' || m.source AND NOT (m.source = 'shadcn-registry-directory' AND m.registry IS NOT NULL))) END)`;

function open(db: DatabaseSync, dir: string): Catalog {
  db.function('fw_ok', { deterministic: true }, (json, name, major) =>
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
      const catalog = ensureDb(from).then((path) => {
        const db = new DatabaseSync(path, { readOnly: true });
        // Every search reads the whole table: map the file rather than copy it page by page.
        db.exec('PRAGMA mmap_size = 536870912; PRAGMA cache_size = -32000');
        return open(db, from);
      });
      cached = { key, catalog };
      // A failed build is tried again on the next call.
      catalog.catch(() => (cached = undefined));
    }
    return cached.catalog;
  };
}

/** Whether a range such as "^1.8 || ^2.0", ">=1.6" or "<2" allows a major version. Unknown range: yes. */
export function supports(range: string | undefined, major: string | undefined): boolean {
  if (!range || !major) return true;
  const want = Number(major);
  if (!Number.isFinite(want)) return false;
  const majorRange = new Range(`>=${want}.0.0 <${want + 1}.0.0`);
  return range.split('||').some((part) => {
    const p = part.trim();
    if (!p) return false;
    if (/^(\*|x|workspace:|catalog:|latest)/.test(p)) return true;
    const parsed = validRange(p);
    if (parsed !== null) {
      return parsed === '*' || intersects(new Range(parsed), majorRange);
    }
    // Ranges semver does not parse: keep the digits heuristic for forms such as "node18".
    return [...p.matchAll(/(?:^|[\s^~=])v?(\d+)(?:\.[\dx*]+)*(?:-[\w.]+)?/g)].some((m) => Number(m[1]) === want);
  });
}

/** Collects the bound values of one statement: nothing a caller typed is ever part of the SQL text. */
class Binder {
  values: Record<string, SQLInputValue> = {};
  private names = new Map<string, string>();
  p = (value: string | number): string => {
    const key = `${typeof value}:${value}`;
    let name = this.names.get(key);
    if (!name) {
      name = `$p${this.names.size}`;
      this.names.set(key, name);
      this.values[name] = value;
    }
    return name;
  };
  /** Runs a statement with the values it mentions (SQLite refuses ones it does not). */
  all(db: DatabaseSync, sql: string) {
    const used = new Set(sql.match(/\$p\d+/g));
    return db.prepare(sql).all(Object.fromEntries(Object.entries(this.values).filter(([name]) => used.has(name))));
  }
}

const many = <T>(value: T | T[] | undefined): T[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);
const or = (parts: string[]) => (parts.length > 1 ? `(${parts.join(' OR ')})` : parts[0]!);
const and = (parts: string[]) => (parts.length > 1 ? `(${parts.join(' AND ')})` : parts[0]!);
const max = (parts: string[]) => (parts.length > 1 ? `max(${parts.join(',')})` : parts[0]!);
/** A sum of parts, nested as a balanced tree so that a long query stays within SQLite's depth limit. */
const sum = (parts: string[]): string => (parts.length > 2 ? `(${sum(parts.slice(0, parts.length >> 1))}+${sum(parts.slice(parts.length >> 1))})` : parts.join('+') || '0');

/** Split into the values wanted and the values to leave out. */
function split(value: Many | undefined, norm: (v: string) => string = fold) {
  const yes: string[] = [], no: string[] = [];
  for (const raw of many(value)) {
    const out = raw.startsWith('-');
    const v = norm(out ? raw.slice(1) : raw);
    if (v) (out ? no : yes).push(v);
  }
  return { yes, no };
}

function frameworkTest(b: Binder, value: string): string {
  const framework = fold(value).replace(/js$/, '').replace(/[^a-z0-9]/g, '');
  const [, name = framework, major] = /^(.*?[a-z])(\d+)$/.exec(framework) ?? [];
  // A value with no letters names no framework (and "||" would match records that have none).
  if (!name) return '0';
  const has = `instr(fwnames, ${b.p(`|${name}|`)})`;
  return major ? `(${has} AND (fw IS NULL OR fw_ok(fw, ${b.p(name)}, ${b.p(Number(major))})))` : has;
}

const dependencyTest = (b: Binder, value: string) => `coalesce(instr(deps, ${b.p(`\n${value}\n`)}), 0)`;
const sourceTest = (b: Binder, value: string) => `(sourcef = ${b.p(value)} OR coalesce(registryf = ${b.p(value)}, 0))`;
const categoryTest = (b: Binder, value: string) => `(instr(category, ${b.p(value)}) OR instr(tags, char(10) || ${b.p(value)} || char(10)))`;
const LOOK_SYNONYMS: Record<string, string[]> = { brutalist: ['brutalist', 'neobrutalism'], neobrutalism: ['neobrutalism', 'brutalist'] };
const lookName = (value: string) => {
  const look = fold(value);
  if (!(STYLES as readonly string[]).includes(look)) throw new QueryError(`unknown look "${value}". Looks: ${STYLES.join(', ')}`);
  return look;
};
const lookTest = (b: Binder, value: string) => {
  const look = lookName(value);
  return or((LOOK_SYNONYMS[look] ?? [look]).map((v) => `instr(looks, ${b.p(`|${v}|`)})`));
};
const kindName = (value: string) => {
  const kind = fold(value);
  if (!(KINDS as readonly string[]).includes(kind)) throw new QueryError(`unknown kind "${value}". Kinds: ${KINDS.join(', ')}`);
  return kind;
};

/** A value of a closed list; `what` names the list in the error. */
const oneOf = (list: readonly string[], what: string) => (value: string) => {
  const found = fold(value);
  if (!list.includes(found)) throw new QueryError(`unknown ${what} "${value}". Values: ${list.join(', ')}`);
  return found;
};

function filters(b: Binder, q: Query): string[] {
  const where: string[] = [];
  const list = (value: Many | undefined, test: (v: string) => string, norm?: (v: string) => string) => {
    const { yes, no } = split(value, norm);
    if (yes.length) where.push(or(yes.map(test)));
    for (const v of no) where.push(`NOT ${test(v)}`);
  };
  list(q.kind, (v) => `kind = ${b.p(v)}`, kindName);
  list(q.framework, (v) => frameworkTest(b, v));
  list(q.source, (v) => sourceTest(b, v));
  list(q.licence, (v) => `instr(licence, ${b.p(v)})`);
  list(q.category, (v) => categoryTest(b, v));
  list(q.look, (v) => lookTest(b, v));
  list(q.offer, (v) => `coalesce(instr(offers, ${b.p(`|${v}|`)}), 0)`, oneOf(OFFER_TYPES, 'offer'));
  list(q.does, (v) => `coalesce(instr(does, ${b.p(`|${v}|`)}), 0)`, oneOf(USES, 'does'));
  list(q.dependency, (v) => dependencyTest(b, v));
  if (q.price) where.push(`price = ${b.p(q.price)}`);
  if (q.vietnamese !== undefined) where.push(`vn = ${b.p(q.vietnamese ? 1 : 0)}`);
  if (q.hasImage !== undefined) where.push(`image IS ${q.hasImage ? 'NOT ' : ''}NULL`);
  if (q.hasPage !== undefined) where.push(`page = ${b.p(q.hasPage ? 1 : 0)}`);
  if (q.minStars !== undefined) where.push(`stars >= ${b.p(q.minStars)}`);
  if (q.updatedSince !== undefined) {
    if (!/^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/.test(q.updatedSince)) throw new QueryError(`updatedSince "${q.updatedSince}" is not a date: use YYYY-MM-DD, YYYY-MM or YYYY`);
    where.push(`updated >= ${b.p(q.updatedSince)}`);
  }
  for (const weight of many(q.weight)) {
    // A variable font has every weight of its axis, and the list of its named weights.
    where.push(`coalesce(instr(weights, ${b.p(`|${Math.trunc(weight)}|`)}), 0)`);
  }
  if (q.style) where.push(`coalesce(instr(styles, ${b.p(`|${q.style}|`)}), 0)`);
  for (const axis of many(q.axis)) where.push(`coalesce(instr(axes, ${b.p(`|${fold(axis)}|`)}), 0)`);
  return where;
}

const COLUMNS = ['name', 'tagtext', 'body'] as const;
const WORD_COLUMNS = ['namew', 'tagw', 'bodyw'] as const;

/** `whole`: the words as they stand; else the start of a word. */
function wordTest(b: Binder, text: string, columns: readonly string[], whole: boolean): string {
  const w = words(fold(text));
  if (!w.trim()) return or((columns === WORD_COLUMNS ? COLUMNS : columns).map((c) => `instr(${c.replace(/w$/, '')}, ${b.p(fold(text))})`));
  const needle = b.p(whole ? w : w.slice(0, -1));
  return or(columns.map((c) => `instr(${c}, ${needle})`));
}

const anywhere = (b: Binder, w: string) => `instr(hay,${b.p(w)})`;
const weighted = (b: Binder, w: string) => `(CASE WHEN instr(name,${b.p(w)}) THEN 100 WHEN instr(tagtext,${b.p(w)}) THEN 20 ELSE 5 END)`;

/** A field:value term. In names and descriptions the value starts a word: name:table is not "sortable". */
function fieldTest(b: Binder, term: Term): string {
  const value = fold(term.raw);
  const text = (column: 'namew' | 'bodyw') => wordTest(b, value, [column], !!term.phrase && !term.prefix);
  switch (term.field!) {
    case 'name': return text('namew');
    case 'desc': return text('bodyw');
    case 'tag': return `instr(tags, ${b.p(term.prefix ? `\n${value}` : `\n${value}\n`)})`;
    case 'dep': return term.prefix ? `coalesce(instr(deps, ${b.p(`\n${value}`)}), 0)` : dependencyTest(b, value);
    case 'licence': return `instr(licence, ${b.p(value)})`;
    case 'source': return term.prefix ? `(instr(sourcef, ${b.p(value)}) = 1 OR coalesce(instr(registryf, ${b.p(value)}) = 1, 0))` : sourceTest(b, value);
    case 'framework': return frameworkTest(b, value);
    case 'kind': return `kind = ${b.p(kindName(value))}`;
    case 'category': return categoryTest(b, value);
    case 'look': return lookTest(b, value);
  }
}

interface Compiled {
  /** SQL condition of the whole tree. */
  where?: string;
  /** Parts of the score of a matching record. */
  scores: string[];
  /** Bare words as typed, for the name bonus. */
  groups: Group[];
}

const bare = (node: Node): boolean => node.type === 'term' && !node.field && !node.phrase && !node.prefix;

function compile(b: Binder, tree: Node | undefined): Compiled {
  const scores: string[] = [];
  const groups: Group[] = [];
  const visit = (node: Node, negated: boolean): string => {
    if (node.type === 'not') return `NOT coalesce(${visit(node.item, !negated)}, 0)`;
    if (node.type === 'or') return or(node.items.map((item) => visit(item, negated)));
    const items = node.type === 'and' ? node.items : [node];
    const parts: string[] = [];
    // Bare words next to each other are read together, so that a two-word Vietnamese term is found.
    const run = items.filter(bare).map((t) => (t as Term).raw).join(' ');
    const expanded = run ? expand(run) : [];
    // Filler words alone carry no meaning ("nút kiểu pixel"): needless next to other words, they only widen a lone query.
    const active = expanded.length > 1 ? expanded.filter((g) => !(g[0]!.length === 1 && STOPWORDS.has(g[0]![0]!))) : expanded;
    for (const group of active) {
      // An exclusion is narrower than a search: "-tab" drops words starting with "tab", not every "sortable".
      if (negated) parts.push(or(group.map((alt) => and(alt.map((w) => wordTest(b, w, WORD_COLUMNS, false))))));
      else {
        const matches = group.map((alt) => and(alt.map((w) => anywhere(b, w))));
        parts.push(or(matches));
        scores.push(max(group.map((alt, n) => `(CASE WHEN ${matches[n]} THEN ${sum(alt.map((w) => weighted(b, w)))} ELSE 0 END)`)));
        groups.push(group);
      }
    }
    for (const item of items) {
      if (bare(item)) continue;
      if (item.type !== 'term') parts.push(visit(item, negated));
      else {
        const test = item.field ? fieldTest(b, item) : wordTest(b, item.raw, WORD_COLUMNS, !item.prefix);
        parts.push(test);
        if (!negated) scores.push(item.field && item.field !== 'name' ? `(CASE WHEN ${test} THEN 5 ELSE 0 END)`
          : `(CASE WHEN ${wordTest(b, item.raw, ['namew'], !item.prefix)} THEN 100 WHEN ${test} THEN 5 ELSE 0 END)`);
        if (!negated && item.field === 'name') scores.push(...nameBonus(b, [fold(item.raw)]));
      }
    }
    return parts.length ? and(parts) : '1';
  };
  return { where: tree && visit(tree, false), scores, groups };
}

/** 1000 for a record named exactly as asked, then names that begin with or contain the words. */
function nameBonus(b: Binder, phrases: string[]): string[] {
  const list = [...new Set(phrases.filter(Boolean))];
  if (!list.length) return [];
  const any = (test: (ph: string) => string) => list.map((ph) => test(b.p(ph))).join(' OR ');
  // "magic card" is the name "magic-card" too.
  const spaced = (ph: string) => b.p(words(ph));
  const exact = list.map((ph) => `name = ${b.p(ph)} OR namew = ${spaced(ph)}`).join(' OR ');
  return [`(CASE WHEN ${exact} THEN 1000 WHEN ${any((ph) => `instr(name,${ph}) = 1`)} THEN 500 WHEN ${list.map((ph) => `instr(namew,${spaced(ph)})`).join(' OR ')} THEN 300 ELSE 0 END)`];
}

/** Sources first among equals (they describe a whole library), then what is used most. */
const TIEBREAK = ['3*own + described - length(name)/1000.0', 'min(coalesce(stars,0),100000)/100000.0'];

const ORDER = {
  relevance: 'score DESC, id',
  stars: 'stars DESC NULLS LAST, score DESC, id',
  updated: 'updated DESC NULLS LAST, score DESC, id',
  name: 'name, id',
};

interface Hit { n: number; id: string; score: number; dupkey: string | null }

/** A query that asks for all its words. */
function strict(catalog: Catalog, q: Query, tree: Node | undefined) {
  const b = new Binder();
  const where = filters(b, q);
  const c = compile(b, tree);
  if (c.where) where.push(c.where);
  const scores = [...c.scores];
  if (c.groups.length) {
    // What was typed, and the whole query put into English, both count as the phrase.
    const typed = c.groups.map((g) => g[0]!.join(' ')).join(' ');
    const english = c.groups.map((g) => (g[1] ?? g[0]!).join(' ')).join(' ');
    scores.push(...nameBonus(b, [typed, english]), ...TIEBREAK);
  } else scores.push(c.scores.length ? TIEBREAK.join('+') : 'own');
  return { b, where, score: sum(scores), groups: c.groups };
}

/** When nothing has every word: how much of the query each record has, rarer words weighing more. */
function loose(catalog: Catalog, q: Query, tree: Node | undefined, alone: boolean) {
  const b = new Binder();
  const where = filters(b, q);
  const soft: Term[] = [];
  const hard: Node[] = [];
  const collect = (node: Node) => {
    if (node.type === 'term' && !node.field) soft.push(node);
    else if (node.type === 'or' || node.type === 'and') node.items.forEach(collect);
    else hard.push(node);
  };
  for (const node of conjuncts(tree)) collect(node);
  const c = compile(b, hard.length > 1 ? { type: 'and', items: hard } : hard[0]);
  if (c.where) where.push(c.where);
  if (!soft.length) return undefined;

  const corrected: Record<string, string> = {};
  const ignored: string[] = [];
  const total = catalog.index.total || 1;
  const df = catalog.db.prepare('SELECT df FROM vocab WHERE word = ?');
  const often = (w: string) => Number(df.get(w)?.df ?? 0);
  const units: { label: string; alternatives: string[][]; weight: number }[] = [];
  const text = soft.map((t) => t.raw).join(' ');
  const typed = restore(text).toLowerCase().split(/\s+/);
  const groups = expand(text);
  const translates = groups.some((g) => g.length > 1);
  for (const group of groups) {
    let own = group[0]!;
    const label = own.join(' ');
    const translated = group.length > 1;
    if (!translated && STOPWORDS.has(own[0]!)) {
      ignored.push(label);
      continue;
    }
    // A word with accents is Vietnamese: the English vocabulary has nothing to correct it with.
    if (!translated && typed.some((t) => t !== fold(t) && fold(t) === own[0])) {
      // With nothing but words: beside ones that have an English form, a lone syllable only finds itself inside
      // other words ("tay" in "stay").
      if (alone && translates) {
        ignored.push(label);
        continue;
      }
      units.push({ label, alternatives: [own], weight: Math.log(1 + total / (1 + often(own[0]!))) });
      continue;
    }
    if (!translated) {
      const fixed = correct(catalog.db, own[0]!);
      if (fixed) own = [(corrected[own[0]!] = fixed)];
    }
    const alternatives = [own, ...group.slice(1), ...(own.length === 1 ? synonyms(own[0]!) : [])];
    const rarity = (alt: string[]) => Math.min(...alt.map(often));
    units.push({ label, alternatives, weight: Math.log(1 + total / (1 + Math.max(...alternatives.map(rarity)))) });
  }
  if (!units.length) return undefined;

  return { b, where, units, corrected, ignored };
}

type Loose = NonNullable<ReturnType<typeof loose>>;

/**
 * The records with the most of the query, weighed by rarity: those with at least half of it, or with any of it if
 * there are none. First one pass notes which units each record has; only the best are then scored.
 */
function closest(db: DatabaseSync, q: Query, l: Loose, fetch: number, sort: keyof typeof ORDER, without?: number) {
  const { b, units } = l;
  const part = (alt: string[]) => and(alt.map((w) => anywhere(b, w)));
  const mask = sum(units.map((u, i) => `(CASE WHEN ${or(u.alternatives.map(part))} THEN ${2 ** i} ELSE 0 END)`));
  const exclude = without === undefined ? [] : [`rowid != ${b.p(without)}`];
  const groups = b.all(db, `SELECT mask, group_concat(n) AS rows, count(*) AS count FROM (SELECT rowid AS n, ${mask} AS mask FROM search ${whereSql([...l.where, ...exclude])} LIMIT -1) WHERE mask > 0 GROUP BY mask`);
  const full = units.reduce((a, u) => a + u.weight, 0);
  const weighed = groups
    .map((g) => ({ coverage: units.reduce((a, u, i) => (Math.floor(Number(g.mask) / 2 ** i) % 2 ? a + u.weight : a), 0), rows: String(g.rows), count: Number(g.count) }))
    .sort((x, y) => y.coverage - x.coverage);
  let kept = weighed.filter((g) => g.coverage >= full * 0.5);
  if (!kept.length) kept = weighed;
  if (!kept.length) return { total: 0, hits: [] as Hit[], rows: [] as number[] };
  const rows = kept.flatMap((g) => g.rows.split(',').map(Number));
  const total = kept.reduce((a, g) => a + g.count, 0);

  const score = sum([
    ...units.map((u) => max(u.alternatives.map((alt) => `(CASE WHEN ${part(alt)} THEN ${b.p(u.weight)} * ${sum(alt.map((w) => weighted(b, w)))} ELSE 0 END)`))),
    ...nameBonus(b, [units.map((u) => u.alternatives[0]!.join(' ')).join(' ')]),
    ...TIEBREAK,
  ]);
  const scored = (rows: string[], order: string, limit: number) => {
    const list = b.p(`[${rows.join(',')}]`);
    return b.all(db, `${hitsSql([`rowid IN (SELECT value FROM json_each(${list}))`], score)}, kept AS (SELECT * FROM hits ${unique(q)})
      SELECT n, id, score, dupkey FROM kept ORDER BY ${order} LIMIT ${limit}`).map(toHit);
  };
  if (sort !== 'relevance') return { total, rows, hits: scored(kept.map((g) => g.rows), ORDER[sort], fetch) };
  const hits: Hit[] = [];
  // Records with the same coverage are ordered by score; go on to less coverage until there are enough.
  for (let at = 0; at < kept.length && hits.length < fetch; ) {
    const tier = kept.filter((g) => g.coverage === kept[at]!.coverage);
    hits.push(...scored(tier.map((g) => g.rows), ORDER.relevance, fetch - hits.length));
    at += tier.length;
  }
  return { total, rows, hits };
}

const whereSql = (where: string[]) => (where.length ? `WHERE ${where.join(' AND ')}` : '');
const toHit = (r: Record<string, unknown>): Hit => ({ n: Number(r.n), id: String(r.id), score: Number(r.score), dupkey: r.dupkey === null ? null : String(r.dupkey) });

/** A font family listed in the catalog and in its provider's feed is one result, unless a source is asked for. */
const unique = (q: Query) => (split(q.source).yes.length ? '' : 'WHERE id NOT IN (SELECT sameas FROM hits WHERE sameas IS NOT NULL)');

const hitsSql = (where: string[], score: string) =>
  `WITH hits AS MATERIALIZED (SELECT rowid AS n, id, sameas, name, stars, updated, dupkey, ${score} AS score FROM search ${whereSql(where)})`;

/** Written with accents, or restored to them. */
const vietnamese = (text: string) => {
  const full = restore(text).toLowerCase();
  return fold(full) !== full;
};

const RRF = 60;
/**
 * Words and meaning count the same, and words win a tie. Except for a Vietnamese query: its words are mostly
 * found inside other words or through the dictionary, so the order is mainly that of meaning.
 */
const VIETNAMESE_MEANING = 3;
/** How many of each ranking are merged. */
const POOL = 100;

/**
 * A meaning match this far from the query, or this much worse than the best one, is not shown. Measured on the
 * tasks of test/search/tasks.json: the first right answer was at 0.42 or more
 * (all but one at 0.45 or more) and within 0.1 of the best.
 */
const FLOOR = 0.43;
const BELOW_BEST = 0.12;

/** Merges two rankings by the places in them; a record named exactly as asked stays first. */
function fuse(text: Hit[], meaning: Hit[], meaningWeight: number): Hit[] {
  const merged = new Map<string, { hit: Hit; value: number }>();
  const add = (list: Hit[], weight: number) => list.forEach((hit, rank) => {
    const at = merged.get(hit.id);
    const value = weight / (RRF + rank);
    if (at) at.value += value;
    else merged.set(hit.id, { hit, value });
  });
  add(text.slice(0, POOL), 1);
  add(meaning.slice(0, POOL), meaningWeight);
  // Records named exactly as asked go first, in the order the words gave them.
  text.slice(0, POOL).forEach((hit, rank) => {
    if (hit.score >= 1000) merged.get(hit.id)!.value = 1 + 1 / (RRF + rank);
  });
  const top = [...merged.values()].sort((a, b) => b.value - a.value).map((m) => m.hit);
  return [...top, ...text.slice(POOL).filter((h) => !merged.has(h.id))];
}

/** Folds repeats of one item into its first place. */
function collapse(hits: Hit[]) {
  const first = new Map<string, Hit>();
  const also = new Map<string, string[]>();
  const kept: Hit[] = [];
  for (const hit of hits) {
    const lead = hit.dupkey === null ? undefined : first.get(hit.dupkey);
    if (lead) also.set(lead.id, [...(also.get(lead.id) ?? []), hit.id]);
    else {
      if (hit.dupkey !== null) first.set(hit.dupkey, hit);
      kept.push(hit);
    }
  }
  return { kept, also };
}

export function search(catalog: Catalog, q: Query, meaning?: Meaning) {
  const limit = Math.min(Math.max(q.limit ?? 10, 1), 50);
  const offset = Math.max(Math.trunc(q.offset ?? 0), 0);
  const sort = q.sort ?? 'relevance';
  const db = catalog.db;

  let like: { n: number; dupkey: string | null; same: string | null } | undefined;
  let tree = parseQuery(q.text ?? '');
  if (q.similar !== undefined) {
    if (tree) throw new QueryError('give query or similar, not both');
    const row = db.prepare('SELECT rowid AS n, dupkey, namew, tags, sameas FROM search WHERE id = ?').get(q.similar);
    if (!row) throw new QueryError(`no record "${q.similar}": use search to find the id`);
    like = { n: Number(row.n), dupkey: row.dupkey === null ? null : String(row.dupkey), same: row.sameas === null ? null : String(row.sameas) };
    // Without vectors, its name and tags stand for it.
    const own = [...new Set(`${row.namew} ${String(row.tags).replace(/[^a-z0-9]+/g, ' ')}`.split(' ').filter((w) => w.length > 2))].slice(0, 8);
    tree = own.length ? { type: 'or', items: own.map((raw) => ({ type: 'term', raw })) } : undefined;
  }

  const mode = q.mode ?? 'both';
  const meant = tree ? conjuncts(tree).filter((n) => n.type !== 'not') : [];
  const vector = like ? meaning?.store.vectorOf(like.n) : meaning?.vector;
  const byMeaning = mode !== 'text' && vector && (like || meant.some((n) => n.type !== 'term' || !n.field)) ? meaning!.store : undefined;

  // ---- the records that have the words ----
  const s = strict(catalog, q, like ? undefined : tree);
  let text: Hit[] = [];
  let textTotal = 0;
  /** The rows of a loosened answer, for its facets. */
  let near: number[] | undefined;
  let loosened: { note: string; corrected?: Record<string, string>; ignored?: string[] } | undefined;
  let units: { label: string; alternatives: string[][] }[] | undefined;
  const wanted = offset + limit;
  const fetch = Math.max(wanted, POOL) + (q.group ? 4 * wanted : 0);
  const useText = !(byMeaning && mode === 'meaning') && !like;

  if (useText) {
    const sql = `${hitsSql(s.where, s.score)}, kept AS (SELECT * FROM hits ${unique(q)})
      SELECT n, id, score, dupkey, (SELECT count(*) FROM kept) AS total FROM kept ORDER BY ${ORDER[sort]} LIMIT ${fetch}`;
    const rows = s.b.all(db, sql);
    textTotal = Number(rows[0]?.total ?? 0);
    text = rows.map(toHit);
  }
  if ((useText && !textTotal && tree) || (like && !byMeaning)) {
    const l = loose(catalog, q, tree, !byMeaning);
    if (l) {
      ({ total: textTotal, hits: text, rows: near } = closest(db, q, l, fetch, sort, like?.n));
      units = l.units;
      if (!like) {
        const fixed = Object.keys(l.corrected).length ? l.corrected : undefined;
        loosened = { note: 'No record has all the words; these are the closest, not exact matches.', corrected: fixed, ignored: l.ignored.length ? l.ignored : undefined };
        // With corrected spelling, names count as exact no more.
        text = text.map((h) => ({ ...h, score: Math.min(h.score, 999) }));
      }
    } else if (!like) loosened = undefined;
  }

  // ---- the records that mean something close ----
  let close: Hit[] = [];
  let similarity: Map<string, number> | undefined;
  if (byMeaning) {
    // Filters and everything that is not a plain word hold for these too.
    const b = new Binder();
    const conditions = filters(b, q);
    const hard = like ? [] : conjuncts(tree).filter((n) => !bare(n) && n.type !== 'or');
    const c = compile(b, hard.length > 1 ? { type: 'and', items: hard } : hard[0]);
    if (c.where) conditions.push(c.where);
    const allowed = conditions.length ? new Set(b.all(db, `SELECT rowid AS n FROM search ${whereSql(conditions)}`).map((r) => Number(r.n))) : undefined;
    const top = byMeaning.nearest(vector!, q.group || mode === 'meaning' ? Math.max(wanted * 3, POOL) : POOL, (n) => n !== like?.n && (!allowed || allowed.has(n)));
    const row = db.prepare('SELECT rowid AS n, id, sameas, name, stars, updated, dupkey, 0 AS score FROM search WHERE rowid = ?');
    const rows = top.map(([n]) => row.get(n)!).filter(Boolean);
    const ids = new Set(rows.map((r) => String(r.id)));
    similarity = new Map(rows.map((r, i) => [String(r.id), top[i]![1]]));
    // "Similar to" asks for the nearest there are.
    const floor = like ? -1 : Math.max(FLOOR, (top[0]?.[1] ?? 0) - BELOW_BEST);
    close = rows.filter((r, i) => top[i]![1] >= floor && (split(q.source).yes.length || r.sameas === null || !ids.has(String(r.sameas)))).map(toHit);
    // Records with only some of the words are held to the same floor: a stray syllable is no match.
    if (loosened) {
      const sim = byMeaning.similarity(vector!);
      const near_ = (n: number) => (sim(n) ?? 1) >= floor;
      text = text.filter((h) => near_(h.n));
      if (near) textTotal = (near = near.filter(near_)).length;
    }
    // Not the record itself under its other listing, nor its mirrors.
    if (like) close = close.filter((h) => h.id !== like!.same && (!like!.dupkey || h.dupkey !== like!.dupkey));
  }

  let ordered: Hit[];
  if (byMeaning && (mode === 'meaning' || like)) ordered = close;
  else if (byMeaning && sort === 'relevance') ordered = fuse(text, close, vietnamese(q.text ?? '') ? VIETNAMESE_MEANING : 1);
  else ordered = text;
  if (byMeaning && mode === 'meaning' && sort !== 'relevance') ordered = sortRows(db, ordered, sort);

  // What the merged list adds to the text matches counts as results too.
  const seen = new Set(text.map((h) => h.id));
  const textIds = byMeaning && ordered !== close && ordered !== text ? ordered.filter((h) => !seen.has(h.id)).length : 0;
  let total = byMeaning && ordered === close ? close.length : textTotal + textIds;

  let also: Map<string, string[]> | undefined;
  if (q.group) {
    const folded = collapse(ordered);
    also = folded.also;
    total -= ordered.length - folded.kept.length;
    ordered = folded.kept;
  }

  const page = ordered.slice(offset, offset + limit);
  const strictIds = loosened || !useText ? undefined : byMeaning && textTotal ? matching(db, s, q, page) : undefined;
  const results = page.map((hit) => {
    const record = catalog.get(hit.id)!;
    return {
      ...brief(record),
      ...(sort === 'stars' || q.minStars !== undefined ? { stars: value(db, hit.n, 'stars') } : {}),
      ...(sort === 'updated' || q.updatedSince !== undefined ? { updated: value(db, hit.n, 'updated') } : {}),
      // Said of every result that may lack the words.
      ...((strictIds && !strictIds.has(hit.id)) || (byMeaning && mode === 'meaning' && !like) ? { match: 'meaning' as const } : {}),
      ...(loosened && units ? { missing: missing(db, hit.n, units) } : {}),
      ...(like && similarity ? { similarity: Math.round(similarity.get(hit.id)! * 100) / 100 } : {}),
      ...(also?.get(hit.id) ? { alsoIn: also.get(hit.id)!.slice(0, 3), copies: also.get(hit.id)!.length } : {}),
    };
  });
  if (byMeaning && !results.length && !offset) loosened = { note: 'Nothing is close to this query.' };
  else if (!textTotal && !loosened && useText && results.length && byMeaning) loosened = { note: 'No record has all the words; these are the closest by meaning, not exact matches.' };

  const asked = split(q.offer).yes;
  return {
    total,
    offset,
    loosened,
    results,
    providers: asked.length ? providers(catalog, results.map((r) => r.id), asked) : undefined,
    nextOffset: offset + limit < total && results.length === limit ? offset + limit : undefined,
    facets: q.facets ? facets(db, s.b, s.where, like || (byMeaning && mode === 'meaning') ? close.map((h) => h.n) : near) : undefined,
  };
}

/** Which of these rows have all the words (the others are there for their meaning). */
function matching(db: DatabaseSync, s: ReturnType<typeof strict>, q: Query, page: Hit[]) {
  if (!page.length) return new Set<string>();
  const rows = s.b.all(db, `SELECT id FROM search ${whereSql([`rowid IN (${page.map((h) => Math.trunc(h.n)).join(',')})`, ...s.where])}`);
  return new Set(rows.map((r) => String(r.id)));
}

const value = (db: DatabaseSync, n: number, column: 'stars' | 'updated') => db.prepare(`SELECT ${column} AS v FROM search WHERE rowid = ?`).get(n)?.v ?? undefined;

function sortRows(db: DatabaseSync, hits: Hit[], sort: keyof typeof ORDER): Hit[] {
  if (!hits.length) return hits;
  const byId = new Map(hits.map((h) => [h.id, h]));
  const rows = db.prepare(`SELECT id, name, stars, updated, 0 AS score FROM search WHERE rowid IN (${hits.map((h) => Math.trunc(h.n)).join(',')}) ORDER BY ${ORDER[sort]}`).all();
  return rows.map((r) => byId.get(String(r.id))!);
}

/** The words of a loosened query that a record does not have. */
function missing(db: DatabaseSync, n: number, units: { label: string; alternatives: string[][] }[]) {
  const text = String(db.prepare('SELECT hay FROM search WHERE rowid = ?').get(n)!.hay);
  const out = units.filter((u) => !u.alternatives.some((alt) => alt.every((w) => text.includes(w)))).map((u) => u.label);
  return out.length ? out : undefined;
}

/** How the matches spread over kinds, frameworks, sources and licences, to narrow a search down. */
function facets(db: DatabaseSync, b: Binder, where: string[], only?: number[]) {
  const condition = only ? `WHERE rowid IN (${only.map((n) => Math.trunc(n)).join(',') || '0'})` : whereSql(where);
  const rows = b.all(db, `SELECT kind, fwnames, coalesce(registry, source) AS source, spdx AS licence, looks, count(*) AS n FROM search ${condition} GROUP BY 1, 2, 3, 4, 5`);
  const counts = { kind: new Map<string, number>(), framework: new Map<string, number>(), source: new Map<string, number>(), licence: new Map<string, number>(), look: new Map<string, number>() };
  for (const row of rows) {
    const add = (facet: keyof typeof counts, value: unknown) => value && counts[facet].set(String(value), (counts[facet].get(String(value)) ?? 0) + Number(row.n));
    add('kind', row.kind);
    add('source', row.source);
    add('licence', row.licence);
    for (const name of String(row.fwnames).split('|')) add('framework', name);
    for (const name of String(row.looks ?? '').split('|')) add('look', name);
  }
  const top = (values: Map<string, number>) => Object.fromEntries([...values].sort((x, y) => y[1] - x[1]).slice(0, 8));
  return { kind: top(counts.kind), framework: top(counts.framework), source: top(counts.source), licence: top(counts.licence), look: top(counts.look) };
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
    styles: r.styles?.length ? sortStyles(r.styles) : undefined,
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

/** An offer as an agent needs it: how it was found and when stay in the data. */
const offerView = ({ via, checked, ...offer }: Offer) => offer;

/** Who publishes a record: its registry, and the source that is not just the directory of registries. */
const ownersOf = (r: CatalogRecord) => {
  const registry = r.attributes?.registry as string | undefined;
  return [...new Set([registry, registry && r.source === 'shadcn-registry-directory' ? undefined : r.source])].filter((x): x is string => Boolean(x));
};

/**
 * What the providers of these records have besides them, each provider once, or undefined if nothing. An item does
 * not repeat it: `providers` is keyed by its registry, else its source.
 */
export function providers(catalog: Catalog, ids: string[], types?: string[]): Record<string, ReturnType<typeof offerView>[]> | undefined {
  const out: Record<string, ReturnType<typeof offerView>[]> = {};
  for (const id of ids) {
    const record = catalog.get(id);
    const owners = record ? ownersOf(record) : [];
    if (!owners.length || out[owners[0]!]) continue;
    const seen = new Map<string, Offer>();
    for (const owner of owners) for (const offer of catalog.get(owner)?.offers ?? []) {
      if (types && !types.includes(offer.type)) continue;
      const key = `${offer.type} ${offer.url}`;
      if (!seen.has(key)) seen.set(key, offer);
    }
    if (seen.size) out[owners[0]!] = sortOffers([...seen.values()]).map(offerView);
  }
  return Object.keys(out).length ? out : undefined;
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
