// The vectors of the records: stored by the text they were made from, and laid out by row for one catalog.
import { DatabaseSync } from 'node:sqlite';

/** Parts of a unit vector of this size are small (rarely past 0.25), so a byte keeps more of them when scaled by this. */
const SCALE = 512;

export function quantize(v: Float32Array): Int8Array {
  const out = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = Math.max(-127, Math.min(127, Math.round(v[i]! * SCALE)));
  return out;
}

/** The first `dims` parts of a vector, scaled back to unit length. */
export function shorten(v: Int8Array, dims: number): Int8Array {
  if (v.length <= dims) return v;
  let sum = 0;
  for (let i = 0; i < dims; i++) sum += v[i]! * v[i]!;
  const scale = SCALE / Math.sqrt(sum || 1);
  const out = new Int8Array(dims);
  for (let i = 0; i < dims; i++) out[i] = Math.max(-127, Math.min(127, Math.round(v[i]! * scale)));
  return out;
}

/** The store of one model: one row per distinct text. */
export function openStore(path: string, readOnly = false): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly, timeout: 10_000 });
  if (!readOnly) db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS vectors(key TEXT PRIMARY KEY, v BLOB NOT NULL) WITHOUT ROWID');
  return db;
}

export class VectorIndex {
  /** Rows of the catalog that have no vector yet: meaning search cannot find them. */
  missing = 0;
  private matrix: Int8Array;
  private has: Uint8Array;

  /**
   * `stored` is the length of the vectors in the store, `dims` how much of each is searched: the model is
   * made so that the start of a vector stands for it, which saves memory and time.
   */
  constructor(catalog: DatabaseSync, store: DatabaseSync, stored: number, readonly dims = stored) {
    const rows = catalog.prepare('SELECT rowid AS n, emb FROM search').all();
    const size = rows.reduce((m, r) => Math.max(m, Number(r.n)), 0) + 1;
    this.matrix = new Int8Array(size * dims);
    this.has = new Uint8Array(size);
    const at = new Map<string, number[]>();
    for (const r of rows) {
      const list = at.get(String(r.emb));
      if (list) list.push(Number(r.n));
      else at.set(String(r.emb), [Number(r.n)]);
    }
    for (const row of store.prepare('SELECT key, v FROM vectors').iterate()) {
      const blob = row.v as Uint8Array;
      if (blob.length !== stored) continue;
      const vector = shorten(new Int8Array(blob.buffer, blob.byteOffset, stored), dims);
      for (const n of at.get(String(row.key)) ?? []) {
        this.matrix.set(vector, n * dims);
        this.has[n] = 1;
      }
    }
    this.missing = rows.length - this.has.reduce((a, b) => a + b, 0);
  }

  get size(): number {
    return this.has.length - 1 - this.missing;
  }

  vectorOf(n: number): Int8Array | undefined {
    return this.has[n] ? this.matrix.subarray(n * this.dims, (n + 1) * this.dims) : undefined;
  }

  /** The cosine of each row with the query; undefined for a row without a vector. */
  similarity(query: Float32Array | Int8Array): (n: number) => number | undefined {
    const q = shorten(query instanceof Int8Array ? query : quantize(query), this.dims);
    const { matrix, has, dims } = this;
    return (n) => {
      if (!has[n]) return undefined;
      let dot = 0;
      for (let i = 0, at = n * dims; i < dims; i++) dot += q[i]! * matrix[at + i]!;
      return dot / (SCALE * SCALE);
    };
  }

  /** The `k` closest rows as [row, cosine], closest first. */
  nearest(query: Float32Array | Int8Array, k: number, allowed: (n: number) => boolean): [number, number][] {
    const q = shorten(query instanceof Int8Array ? query : quantize(query), this.dims);
    const { matrix, has, dims } = this;
    const best: [number, number][] = [];
    let floor = -Infinity;
    for (let n = 1; n < has.length; n++) {
      if (!has[n]) continue;
      let dot = 0;
      for (let i = 0, at = n * dims; i < dims; i++) dot += q[i]! * matrix[at + i]!;
      if (dot <= floor || !allowed(n)) continue;
      // Kept sorted by hand: k is small.
      let j = best.length;
      while (j > 0 && best[j - 1]![1] < dot) j--;
      best.splice(j, 0, [n, dot]);
      if (best.length > k) best.pop();
      if (best.length === k) floor = best[k - 1]![1];
    }
    return best.map(([n, dot]) => [n, dot / (SCALE * SCALE)]);
  }
}
