import type { Ajv2020, ValidateFunction } from 'ajv/dist/2020.js';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CatalogRecord, Index, JobState, Source } from './types.js';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const SHIPPED_DIR = join(ROOT, 'data');
export const userDir = () =>
  process.env.FRONTEND_SOURCES_DATA_DIR || join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'frontend-sources-mcp');

export const loadSources = (path = process.env.FRONTEND_SOURCES_FILE || join(ROOT, 'sources.json')): Source[] => JSON.parse(readFileSync(path, 'utf8'));

// Loaded on first use: the server never validates, and the validator costs memory.
const require = createRequire(import.meta.url);
let validator: ValidateFunction | undefined;

function compile(): ValidateFunction {
  const { Ajv2020: Ajv } = require('ajv/dist/2020.js') as { Ajv2020: new (o: object) => Ajv2020 };
  const addFormats = require('ajv-formats') as (ajv: Ajv2020) => void;
  const ajv = new Ajv({ allErrors: false, strict: false });
  addFormats(ajv);
  return ajv.compile(JSON.parse(readFileSync(join(ROOT, 'schema', 'record.schema.json'), 'utf8')));
}

/** undefined if the record matches the schema, else what is wrong. */
export const invalid = (record: unknown): string | undefined => {
  validator ??= compile();
  return validator(record) ? undefined : `${validator.errors![0]!.instancePath || '(record)'} ${validator.errors![0]!.message}`;
};

export interface Dataset { dir: string; index: Index; records: CatalogRecord[] }

export function readIndex(dir: string): Index | undefined {
  try {
    const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as Index;
    return index.schemaVersion === 1 ? index : undefined;
  } catch {
    return undefined;
  }
}

export function readDataset(dir: string): Dataset | undefined {
  // A concurrent update can remove the files of the index just read; reading again gets the new one.
  for (let attempt = 0; attempt < 3; attempt++) {
    const index = readIndex(dir);
    if (!index) return undefined;
    try {
      const records: CatalogRecord[] = [];
      for (const file of index.files) for (const r of JSON.parse(readFileSync(join(dir, file.path), 'utf8')) as CatalogRecord[]) records.push(r);
      return { dir, index, records };
    } catch (e) {
      if (attempt === 2) throw e;
    }
  }
  return undefined;
}

/** The data in use: the updated copy in the user's data folder, unless the one shipped with the package is newer. */
export function activeDir(user = userDir(), shipped = SHIPPED_DIR): string {
  const a = readIndex(user);
  const b = readIndex(shipped);
  return a && (!b || a.generatedAt >= b.generatedAt) ? user : shipped;
}

const MAX_FILE_BYTES = 20_000_000;

/** Writes every file under a new name and then swaps index.json, so readers see the old data or the new, never a mix. */
export function writeDataset(dir: string, records: CatalogRecord[], jobs: Record<string, JobState>, generatedAt: string): Index {
  mkdirSync(dir, { recursive: true });
  for (const r of records) {
    const problem = invalid(r);
    if (problem) throw new Error(`invalid record ${r.id}: ${problem}`);
  }
  const counts: Record<string, number> = {};
  const byKind = new Map<string, string[]>();
  for (const r of [...records].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    counts[r.kind] = (counts[r.kind] ?? 0) + 1;
    let lines = byKind.get(r.kind);
    if (!lines) byKind.set(r.kind, (lines = []));
    lines.push(JSON.stringify(r));
  }
  const files: Index['files'] = [];
  for (const [kind, lines] of [...byKind].sort()) {
    for (let start = 0, part = 1; start < lines.length; part++) {
      let end = start, size = 0;
      while (end < lines.length && (end === start || size + lines[end]!.length < MAX_FILE_BYTES)) size += Buffer.byteLength(lines[end++]!) + 2;
      const text = `[\n${lines.slice(start, end).join(',\n')}\n]\n`;
      const sha256 = createHash('sha256').update(text).digest('hex');
      const path = `${kind}-${part}.${sha256.slice(0, 8)}.json`;
      if (!existsSync(join(dir, path)) || statSync(join(dir, path)).size !== Buffer.byteLength(text)) {
        writeFileSync(join(dir, `${path}.tmp`), text);
        renameSync(join(dir, `${path}.tmp`), join(dir, path));
      }
      files.push({ path, sha256, count: end - start, bytes: Buffer.byteLength(text) });
      start = end;
    }
  }
  const index: Index = { schemaVersion: 1, generatedAt, total: records.length, counts, files, jobs };
  const tmp = join(dir, `index.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(index, null, 1) + '\n');
  renameSync(tmp, join(dir, 'index.json'));
  const keep = new Set(files.map((f) => f.path));
  for (const name of readdirSync(dir)) if (/^[a-z-]+-\d+\.[0-9a-f]{8}\.json(\.tmp)?$/.test(name) && !keep.has(name)) rmSync(join(dir, name), { force: true });
  return index;
}
