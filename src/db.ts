import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Busy, acquireLock } from './lock.js';
import { readIndex, userDir } from './store.js';
import { docOf, docKey } from './doc.js';
import { sortStyles, styleHay } from './styles.js';
import { fold, words } from './text.js';
import { useHay } from './uses.js';
import type { CatalogRecord, Index } from './types.js';

/** Raise when the tables or what goes into them change, so that old files are rebuilt. */
export const VERSION = 5;
/** The version servers ask for that do not say which. The tables only gained columns since, so they can read a new file. */
const OLD_VERSION = 3;

const DIRECTORY_SOURCE = 'shadcn-registry-directory';

export const dbKey = (index: Index, version = VERSION) =>
  createHash('sha256').update(`${version}|${index.files.map((f) => f.sha256).join()}|${JSON.stringify(index.jobs)}`).digest('hex').slice(0, 16);

const count = (values: Map<string, number>, value: string | undefined) => value && values.set(value, (values.get(value) ?? 0) + 1);
const top = (values: Map<string, number>, n: number) => Object.fromEntries([...values].sort((a, b) => b[1] - a[1]).slice(0, n));

const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);
const numbers = (value: unknown) => (Array.isArray(value) && value.length ? `|${value.join('|')}|` : null);

export interface SourceRow { id: string; name: string; kind: string; group?: string; items: number; status: string }

/** Fills an empty database from batches of records (one batch per data file, so memory stays bounded). */
export function fill(db: DatabaseSync, batches: Iterable<CatalogRecord[]>, index: Index) {
  db.exec(`
    CREATE TABLE records(id TEXT PRIMARY KEY, json TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE search(id TEXT NOT NULL, kind TEXT, source TEXT, sourcef TEXT, registry TEXT, registryf TEXT, price TEXT, vn INTEGER,
      licence TEXT, category TEXT, tags TEXT, fwnames TEXT, fw TEXT, own INTEGER, sameas TEXT, described INTEGER, image TEXT,
      name TEXT, tagtext TEXT, body TEXT,
      namew TEXT, tagw TEXT, bodyw TEXT, deps TEXT, page INTEGER, stars INTEGER, updated TEXT, weights TEXT, styles TEXT, axes TEXT, dupkey TEXT, emb TEXT, spdx TEXT, hay TEXT, looks TEXT, offers TEXT, does TEXT);
    CREATE TABLE vocab(word TEXT PRIMARY KEY, df INTEGER) WITHOUT ROWID;
    CREATE TEMP TABLE owners(owner TEXT PRIMARY KEY, stars INTEGER, updated TEXT, offers TEXT);
    CREATE TABLE images(owner TEXT PRIMARY KEY, url TEXT) WITHOUT ROWID;
    CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;
    BEGIN;`);
  const addRecord = db.prepare('INSERT OR IGNORE INTO records VALUES(?, ?)');
  const addSearch = db.prepare(`INSERT INTO search VALUES(${Array(37).fill('?').join(',')})`);
  const addImage = db.prepare('INSERT OR IGNORE INTO images VALUES(?, ?)');
  const facets = { kind: new Map<string, number>(), framework: new Map<string, number>(), licence: new Map<string, number>(), price: new Map<string, number>(), category: new Map<string, number>(), looks: new Map<string, number>() };
  const items = new Map<string, number>();
  const sources: SourceRow[] = [];
  const statuses = new Map<string, number>();
  const vocab = new Map<string, number>();
  const addOwner = db.prepare('INSERT OR IGNORE INTO owners VALUES(?, ?, ?, ?)');

  for (const records of batches) {
    for (const r of records) {
      const a = r.attributes ?? {};
      const registry = a.registry === undefined ? undefined : String(a.registry);
      const own = r.id === r.source;
      addRecord.run(r.id, JSON.stringify(r));
      const name = fold(`${r.name} ${r.title && r.kind !== 'registry' && !own ? r.title : ''}`).trim();
      const tagtext = fold([r.category, ...(r.tags ?? []), r.source, registry, a.package].filter(Boolean).join(' '));
      const body = fold([r.description, r.title, a.catalogNote].filter(Boolean).join(' '));
      const [namew, tagw, bodyw] = [words(name), words(tagtext), words(body)];
      for (const word of new Set(`${namew}${tagw}${bodyw}`.split(' '))) if (/^[a-z]{3,24}$/.test(word)) count(vocab, word);
      const used = [...list(a.dependencies), ...Object.keys((a.peerDependencies as object) ?? {})].map((d) => fold(d.replace(/(.)@[^@/]*$/, '$1')));
      const release = (a.latestRelease as { publishedAt?: string } | undefined)?.publishedAt;
      const updated = (a.pushedAt ?? release ?? a.lastModified) as string | undefined;
      const stars = typeof a.stars === 'number' ? a.stars : null;
      // The record of a registry or source lends its stars and date to what it publishes.
      const owner = r.kind === 'registry' && registry ? registry : own ? `source:${r.id}` : undefined;
      const offers = r.offers?.length ? `|${[...new Set(r.offers.map((o) => o.type))].join('|')}|` : null;
      if (owner) addOwner.run(owner, stars, updated?.slice(0, 10) ?? null, offers);
      const description = fold(r.description ?? '').replace(/[^a-z0-9]+/g, ' ').trim();
      addSearch.run(
        r.id, r.kind, r.source, fold(r.source), registry ?? null, registry ? fold(registry) : null, r.price ?? null,
        a.vietnamese === undefined ? null : a.vietnamese ? 1 : 0, fold(r.licence ?? ''), fold(r.category ?? ''),
        `\n${(r.tags ?? []).map(fold).join('\n')}\n`,
        `|${(r.frameworks ?? []).map((f) => f.name.replace(/[^a-z0-9]/g, '')).join('|')}|`,
        r.frameworks?.some((f) => f.range) ? JSON.stringify(r.frameworks) : null,
        own ? 1 : 0, (a.sameAs as string | undefined) ?? null, r.description ? 1 : 0, r.images?.[0]?.url ?? null,
        name, tagtext, body, namew, tagw, bodyw,
        used.length ? `\n${used.join('\n')}\n` : null,
        r.links.page ? 1 : 0, stars, updated?.slice(0, 10) ?? null,
        numbers(a.weights), numbers(a.styles), numbers((a.axes as { tag: string }[] | undefined)?.map((x) => fold(x.tag))),
        // Mirrored registries repeat an item: same name, same words about it.
        description.length >= 20 ? `${namew.trim()}|${description.slice(0, 100)}` : null,
        docKey(docOf(r)),
        r.licence ?? null,
        // All three at once, for "is this word anywhere"; the words of looks and uses stay out of the embedded text.
        `${name}\n${tagtext}\n${body}${r.styles?.length ? `\n${styleHay(r.styles)}` : ''}${r.does?.length ? `\n${useHay(r.does)}` : ''}`,
        r.styles?.length ? `|${sortStyles(r.styles).join('|')}|` : null,
        offers, r.does?.length ? `|${r.does.join('|')}|` : null,
      );
      // A registry's picture stands for its items, a source's for what it publishes.
      if (r.images?.[0] && (r.kind === 'registry' && registry)) addImage.run(registry, r.images[0].url);
      else if (r.images?.[0] && own) addImage.run(`source:${r.id}`, r.images[0].url);

      count(facets.kind, r.kind);
      for (const f of r.frameworks ?? []) count(facets.framework, f.name);
      count(facets.licence, r.licence);
      count(facets.price, r.price);
      count(facets.category, r.category);
      for (const style of r.styles ?? []) count(facets.looks, style);
      if (own) {
        sources.push({ id: r.id, name: r.name, kind: r.kind, group: r.category, items: 0, status: r.status });
        count(statuses, r.status);
      } else items.set(r.source, (items.get(r.source) ?? 0) + 1);
    }
  }
  const word = db.prepare('INSERT INTO vocab VALUES(?, ?)');
  for (const [w, df] of vocab) word.run(w, df);
  for (const column of ['stars', 'updated']) {
    db.exec(`UPDATE search SET ${column} = coalesce(${column}, (SELECT ${column} FROM owners WHERE owner = search.registry),
      (SELECT ${column} FROM owners WHERE owner = 'source:' || search.source AND NOT (search.source = '${DIRECTORY_SOURCE}' AND search.registry IS NOT NULL)))`);
  }
  // An item has the offers of its registry and those of its source.
  db.exec(`UPDATE search SET offers = nullif(coalesce(offers, '') || coalesce((SELECT offers FROM owners WHERE owner = search.registry), '')
    || coalesce((SELECT offers FROM owners WHERE owner = 'source:' || search.source AND NOT (search.source = '${DIRECTORY_SOURCE}' AND search.registry IS NOT NULL)), ''), '')
    WHERE own = 0`);
  for (const s of sources) s.items = items.get(s.id) ?? 0;
  sources.sort((a, b) => b.items - a.items || (a.id < b.id ? -1 : 1));
  const meta = db.prepare('INSERT INTO meta VALUES(?, ?)');
  meta.run('index', JSON.stringify(index));
  meta.run('sources', JSON.stringify(sources));
  meta.run('facets', JSON.stringify({ kind: top(facets.kind, 20), framework: top(facets.framework, 15), licence: top(facets.licence, 12), price: top(facets.price, 3), category: top(facets.category, 25), look: top(facets.looks, 21) }));
  meta.run('statuses', JSON.stringify(Object.fromEntries(statuses)));
  db.exec('CREATE INDEX search_id ON search(id); COMMIT');
}

function* batches(dir: string, index: Index): Generator<CatalogRecord[]> {
  for (const file of index.files) yield JSON.parse(readFileSync(join(dir, file.path), 'utf8'));
}

/** Where the database files go; the system temp folder if the data folder cannot be written. */
export function dbDir(): string {
  for (const dir of [join(userDir(), 'search'), join(tmpdir(), 'frontend-sources-mcp-search')]) {
    try {
      mkdirSync(dir, { recursive: true });
      const probe = join(dir, `.probe.${process.pid}`);
      mkdirSync(probe);
      rmSync(probe, { recursive: true });
      return dir;
    } catch {
      // Try the next one.
    }
  }
  throw new Error('no writable folder for the search database');
}

const dbPath = (index: Index) => join(dbDir(), `${dbKey(index)}.sqlite`);

/** Builds the database of one data folder, if missing. Written aside and renamed, so it is whole or absent. */
export function buildDb(dataDir: string): string {
  for (let attempt = 0; ; attempt++) {
    const index = readIndex(dataDir);
    if (!index) throw new Error(`no catalog data in ${dataDir}`);
    const path = dbPath(index);
    if (existsSync(path)) return path;
    const tmp = `${path}.${process.pid}.tmp`;
    rmSync(tmp, { force: true });
    const db = new DatabaseSync(tmp);
    try {
      db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;');
      fill(db, batches(dataDir, index), index);
      db.close();
      renameSync(tmp, path);
      prune(path);
      return path;
    } catch (e) {
      db.close();
      rmSync(tmp, { force: true });
      // An update can swap the data files under our feet; read the new index.
      if (attempt >= 2) throw e;
    }
  }
}

/**
 * A server started before an upgrade asks this newer code to build, then opens the file name it knows.
 * Give it that name too.
 */
export function buildForOldServer(dataDir: string, version = OLD_VERSION): string {
  const path = buildDb(dataDir);
  const old = join(dbDir(), `${dbKey(readIndex(dataDir)!, version)}.sqlite`);
  if (!existsSync(old)) {
    try {
      linkSync(path, old);
    } catch {
      copyFileSync(path, old);
    }
  }
  return path;
}

/** Keeps the few newest databases: servers of other data folders may still use them. */
function prune(keep: string) {
  const dir = dbDir();
  const files = readdirSync(dir).filter((f) => /\.sqlite(\.\d+\.tmp)?$/.test(f)).map((f) => join(dir, f)).filter((f) => f !== keep);
  const age = (f: string) => statSync(f).mtimeMs;
  try {
    for (const f of files.filter((f) => f.endsWith('.tmp') && Date.now() - age(f) > 600_000)) rmSync(f, { force: true });
    for (const f of files.filter((f) => f.endsWith('.sqlite')).sort((a, b) => age(b) - age(a)).slice(2)) rmSync(f, { force: true });
  } catch {
    // Another process pruned at the same time.
  }
}

/** Build under a lock: of several servers starting at once, one builds and the others wait for its file. */
export async function buildLocked(dataDir: string, build: () => Promise<void>): Promise<string> {
  const started = Date.now();
  for (;;) {
    const index = readIndex(dataDir);
    if (!index) throw new Error(`no catalog data in ${dataDir}`);
    const path = dbPath(index);
    if (existsSync(path)) return path;
    let release: (() => void) | undefined;
    try {
      release = acquireLock(dbDir());
    } catch (e) {
      if (!(e instanceof Busy)) throw e;
      if (Date.now() - started > 120_000) throw new Error('timed out waiting for the search database');
      await new Promise((r) => setTimeout(r, 100));
      continue;
    }
    try {
      if (!existsSync(path)) await build();
      if (!existsSync(dbPath(readIndex(dataDir)!))) await build();
      return dbPath(readIndex(dataDir)!);
    } finally {
      release();
    }
  }
}

/** Parsing the whole catalog takes hundreds of MB, so it happens in a process that then ends. */
const inChild = (dataDir: string) => () =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('cli.js', import.meta.url)), 'index', '--dir', dataDir, '--schema', String(VERSION)], { stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    child.stderr.on('data', (c) => (errors = (errors + c).slice(-500)));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`could not build the search database: ${errors}`))));
  });

export const ensureDb = (dataDir: string) => buildLocked(dataDir, inChild(dataDir));
