// Meaning search: the vectors of the query and of the records, and how they are made and kept.
import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ensureDb } from './db.js';
import { toEmbed } from './dictionary.js';
import { docKey, docOf } from './doc.js';
import { acquireLock } from './lock.js';
import { MODEL, modelDir, modelPath, unavailable, vectorFile } from './model.js';
import { meantText, parseQuery } from './query.js';
import { search, type Catalog, type Meaning, type Query } from './search.js';
import { VectorIndex, openStore, quantize } from './vectors.js';
import type { CatalogRecord } from './types.js';

const IDLE_MS = 5 * 60_000;
const BATCH = 32;

/** A child that holds the model. It ends after a quiet while, which gives its memory back. */
function embedderProcess() {
  let child: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  let next = 0;
  const waiting = new Map<number, { resolve: (v: Float32Array) => void; reject: (e: Error) => void }>();
  const stop = () => {
    child?.kill();
    child = undefined;
  };
  const start = () => {
    const made = fork(fileURLToPath(new URL('cli.js', import.meta.url)), ['embedder'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'advanced' });
    made.on('message', (m: { id: number; vector?: Float32Array; error?: string }) => {
      const call = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.vector) call?.resolve(m.vector);
      else call?.reject(new Error(m.error));
    });
    const ended = () => {
      if (child === made) child = undefined;
      for (const call of waiting.values()) call.reject(new Error('the embedding process ended'));
      waiting.clear();
    };
    made.on('error', ended);
    made.on('exit', ended);
    // It must not keep a closing server alive.
    made.unref();
    return made;
  };
  return (text: string) => new Promise<Float32Array>((resolve, reject) => {
    child ??= start();
    child.channel?.ref();
    clearTimeout(timer);
    timer = setTimeout(stop, IDLE_MS);
    timer.unref();
    const id = next++;
    const limit = setTimeout(() => {
      waiting.delete(id);
      stop();
      reject(new Error('embedding the query took too long'));
    }, 30_000);
    const done = () => {
      clearTimeout(limit);
      if (waiting.size === 0) child?.channel?.unref();
    };
    waiting.set(id, { resolve: (v) => (done(), resolve(v)), reject: (e) => (done(), reject(e)) });
    child.send({ id, text });
  });
}

/** The other side of `embedderProcess`. */
export async function serveEmbedder() {
  const embedder = (await import('./embedder.js')).loadEmbedder();
  embedder.catch(() => {});
  process.on('message', async ({ id, text }: { id: number; text: string }) => {
    try {
      const [vector] = await (await embedder)([text]);
      process.send!({ id, vector });
    } catch (e) {
      process.send!({ id, error: (e as Error).message });
    }
  });
  process.on('disconnect', () => process.exit(0));
}

export type Found = ReturnType<typeof search> & { semantic?: string };

export function createSemantic(embed: (text: string) => Promise<Float32Array> = embedderProcess(), why: () => string | undefined = unavailable) {
  // The loaded vectors of the catalog in use, given back after a quiet while like the model.
  let known: { catalog: Catalog; at: number; index: VectorIndex } | undefined;
  let forget: NodeJS.Timeout | undefined;
  const queries = new Map<string, Float32Array>();

  const index = (catalog: Catalog): VectorIndex => {
    // A run that adds vectors changes the file's time: read again then.
    const path = vectorFile();
    const at = Math.max(statSync(path).mtimeMs, existsSync(`${path}-wal`) ? statSync(`${path}-wal`).mtimeMs : 0);
    if (known?.catalog !== catalog || known.at !== at) {
      const store = openStore(path, true);
      try {
        known = { catalog, at, index: new VectorIndex(catalog.db, store, MODEL.dims, MODEL.searchDims) };
      } finally {
        store.close();
      }
    }
    clearTimeout(forget);
    forget = setTimeout(() => (known = undefined), IDLE_MS);
    forget.unref();
    return known.index;
  };

  const vectorOf = async (text: string) => {
    let vector = queries.get(text);
    if (!vector) {
      vector = await embed(MODEL.query + text);
      queries.set(text, vector);
      if (queries.size > 100) queries.delete(queries.keys().next().value!);
    }
    return vector;
  };

  /** `search`, with meaning when the query has words to mean something and the model is there. */
  async function find(catalog: Catalog, q: Query): Promise<Found> {
    if (q.mode === 'text') return search(catalog, q);
    // Reading the query first: a mistake in it is reported whatever the model does.
    const text = meantText(parseQuery(q.text ?? ''));
    if (!text && q.similar === undefined) return search(catalog, q);
    const off = why();
    let meaning: Meaning | undefined;
    let problem = off;
    if (!off) {
      try {
        const store = index(catalog);
        meaning = { store, vector: text ? await vectorOf(toEmbed(text)) : new Float32Array(0) };
      } catch (e) {
        problem = (e as Error).message;
      }
    }
    const out = search(catalog, q, meaning);
    if (problem) return { ...out, semantic: `meaning search is off (${problem}); these are text matches only` };
    if (meaning!.store.missing > catalog.index.total / 100) return { ...out, semantic: `${meaning!.store.missing} records have no vector yet: meaning cannot find them until an update embeds them` };
    return out;
  }

  /** For status: counts what is stored, without loading it. */
  const state = () => {
    const off = why();
    if (off) return { model: MODEL.id, off };
    const store = openStore(vectorFile(), true);
    try {
      return { model: MODEL.id, vectors: Number(store.prepare('SELECT count(*) AS n FROM vectors').get()!.n) };
    } finally {
      store.close();
    }
  };

  return { find, state };
}

// ---- installing the model and making vectors ----

const sha256 = async (path: string) => {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
};

/** Downloads the model files of the pinned revision and checks each against its SHA-256. */
export async function installModel(log: (line: string) => void = () => {}) {
  mkdirSync(modelDir(), { recursive: true });
  for (const [file, size, hash] of MODEL.files) {
    const path = modelPath(file);
    if (existsSync(path) && statSync(path).size === size && (await sha256(path)) === hash) continue;
    const url = `https://huggingface.co/${MODEL.repo}/resolve/${MODEL.revision}/${file}`;
    log(`downloading ${file} (${Math.round(size / 1e6)} MB)`);
    const response = await fetch(url, { headers: { 'user-agent': 'frontend-sources-mcp' } });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} for ${url}`);
    const part = `${path}.part`;
    try {
      await pipeline(Readable.fromWeb(response.body as never), createWriteStream(part));
      if ((await sha256(part)) !== hash) throw new Error(`${file} does not match its checksum`);
      renameSync(part, path);
    } finally {
      rmSync(part, { force: true });
    }
  }
}

/** Embeds the records that have no vector for their text, and drops vectors no record has any more. */
export async function embedRecords(dataDir: string, onProgress?: (done: number, total: number) => void, embedder?: (texts: string[]) => Promise<Float32Array[]>) {
  const started = Date.now();
  const path = vectorFile();
  mkdirSync(dirname(path), { recursive: true });
  const release = acquireLock(dirname(path));
  try {
    const catalog = new DatabaseSync(await ensureDb(dataDir), { readOnly: true });
    const store = openStore(path);
    try {
      const have = new Set(store.prepare('SELECT key FROM vectors').all().map((r) => String(r.key)));
      const wanted = new Set<string>();
      const todo = new Map<string, string>();
      for (const row of catalog.prepare('SELECT s.emb, r.json FROM search s JOIN records r ON r.id = s.id').iterate()) {
        const key = String(row.emb);
        wanted.add(key);
        if (have.has(key) || todo.has(key)) continue;
        const doc = docOf(JSON.parse(String(row.json)) as CatalogRecord);
        if (docKey(doc) === key) todo.set(key, doc);
      }
      // Texts of one length together: less padding, so faster.
      const list = [...todo].sort((a, b) => a[1].length - b[1].length);
      const embed = list.length ? (embedder ?? (await (await import('./embedder.js')).loadEmbedder())) : undefined;
      const insert = store.prepare('INSERT OR REPLACE INTO vectors VALUES(?, ?)');
      for (let at = 0; at < list.length; at += BATCH) {
        const batch = list.slice(at, at + BATCH);
        const vectors = await embed!(batch.map(([, doc]) => MODEL.document + doc));
        store.exec('BEGIN');
        batch.forEach(([key], i) => insert.run(key, new Uint8Array(quantize(vectors[i]!).buffer)));
        store.exec('COMMIT');
        onProgress?.(at + batch.length, list.length);
      }
      const gone = [...have].filter((key) => !wanted.has(key));
      const drop = store.prepare('DELETE FROM vectors WHERE key = ?');
      store.exec('BEGIN');
      for (const key of gone) drop.run(key);
      store.exec('COMMIT');
      return { embedded: list.length, removed: gone.length, total: wanted.size, seconds: Math.round((Date.now() - started) / 1000) };
    } finally {
      store.close();
      catalog.close();
    }
  } finally {
    release();
  }
}
