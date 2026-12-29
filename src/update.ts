import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Context } from './adapters/context.js';
import { apply, lookUp, mergeCaches, readCache as readPages, writeCache } from './enrich.js';
import { planJobs, type Job, type Plan } from './jobs.js';
import { acquireLock } from './lock.js';
import { applyOffers, loadOffers, lookUpDocs, mergeDocs, readDocs, writeDocs, type DocsCache } from './offers.js';
import { merge, type JobResult, type Report } from './merge.js';
import { FetchError, createFetcher, type Fetcher } from './net/http.js';
import { ensureDb } from './db.js';
import { existsSync } from 'node:fs';
import { unavailable, vectorFile } from './model.js';
import { readState, type Selector, type UpdateState } from './state.js';
import { SHIPPED_DIR, activeDir, invalid, loadSources, readDataset, userDir, writeDataset } from './store.js';
import type { CatalogRecord, Kind, Source } from './types.js';

export type { Selector, UpdateState };
export { readState };

export interface UpdateOptions extends Selector {
  /** Write the repository's own data/ instead of the user's data folder. */
  repo?: boolean;
  dir?: string;
  sources?: Source[];
  fetch?: Fetcher;
  /** GitHub token to use with a custom fetch, which bypasses the usual sign-in lookup. */
  githubToken?: string;
  now?: () => Date;
  concurrency?: number;
  onProgress?: (state: UpdateState) => void;
}

export async function githubToken(): Promise<string | undefined> {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try {
    return (await promisify(execFile)('gh', ['auth', 'token'], { timeout: 10_000 })).stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

function writeJson(path: string, value: unknown) {
  writeFileSync(`${path}.tmp`, JSON.stringify(value));
  renameSync(`${path}.tmp`, path);
}

const RESUME_MS = 6 * 3600_000;

/** Looks up pages and images for the data there is, without fetching the sources again. */
export async function addImages(options: { repo?: boolean; minutes: number; onProgress?: (done: number, total: number) => void }) {
  const dir = options.repo ? SHIPPED_DIR : userDir();
  const release = acquireLock(dir);
  try {
    const data = readDataset(options.repo ? dir : activeDir(dir))!;
    const cache = mergeCaches(readPages(SHIPPED_DIR), readPages(dir));
    const fetch = createFetcher({ maxRequests: 80_000 });
    let records = data.records;
    await lookUp(records, records, cache, { fetch, deadline: Date.now() + options.minutes * 60_000, onProgress: options.onProgress, save: () => writeCache(dir, cache) });
    writeCache(dir, cache);
    records = apply(records, cache);
    writeDataset(dir, records, data.index.jobs, new Date().toISOString());
    return { records: records.length, requests: fetch.requests(), withImage: records.filter((r) => r.images).length };
  } finally {
    release();
  }
}

/** Looks for the docs feeds that are due and puts all offers on the records there are, without fetching the sources again. */
export async function addOffers(options: { repo?: boolean; minutes: number; onProgress?: (done: number, total: number) => void }) {
  const dir = options.repo ? SHIPPED_DIR : userDir();
  const release = acquireLock(dir);
  try {
    const data = readDataset(options.repo ? dir : activeDir(dir))!;
    const cache = mergeDocs(readDocs(SHIPPED_DIR), readDocs(dir));
    const fetch = createFetcher({ cacheDir: join(options.repo ? join(SHIPPED_DIR, '..') : dir, '.cache', 'http') });
    const now = new Date().toISOString();
    const docs = await lookUpDocs({ fetch, now, githubToken: await githubToken() }, data.records, cache, {
      deadline: Date.now() + options.minutes * 60_000, onProgress: options.onProgress, save: () => writeDocs(dir, cache),
    });
    const records = applyOffers(data.records, cache, loadOffers(), loadSources());
    writeDataset(dir, records, data.index.jobs, now);
    return { ...docs, requests: fetch.requests(), providers: records.filter((r) => r.offers).length, withDocs: Object.values(cache).filter((d) => d.url).length };
  } finally {
    release();
  }
}

/** Which jobs a selector means. `source` accepts a source id or a registry name such as @magicui. */
export function select(plan: Plan, { source, kind }: Selector, kindsOfJob: Map<string, Set<Kind>>): Job[] {
  return plan.jobs.filter((job) => {
    if (source && job.source !== source && job.id !== `registry:${source}`) return false;
    // What a job produced last time says more than what it could produce.
    if (kind && !(kindsOfJob.get(job.id) ?? new Set(job.kinds)).has(kind)) return false;
    return true;
  });
}

export async function update(options: UpdateOptions = {}): Promise<UpdateState> {
  const dir = options.dir ?? (options.repo ? SHIPPED_DIR : userDir());
  // The HTTP cache and resume files stay out of the data folder that gets committed.
  const cache = options.repo ? join(SHIPPED_DIR, '..', '.cache') : join(dir, '.cache');
  const release = acquireLock(dir);
  const started = (options.now ?? (() => new Date()))();
  const selector: Selector = { source: options.source, kind: options.kind };
  const state: UpdateState = { pid: process.pid, selector, startedAt: started.toISOString(), done: 0, total: 0 };
  let lastSaved = 0;
  const save = (force = false) => {
    if (!force && Date.now() - lastSaved < 1000) return;
    lastSaved = Date.now();
    writeJson(join(dir, 'update-state.json'), state);
    options.onProgress?.(state);
  };
  try {
    save(true);
    const fetch = options.fetch ?? createFetcher({ cacheDir: join(cache, 'http') });
    const ctx: Context = { fetch, now: state.startedAt, githubToken: options.githubToken ?? (options.fetch ? undefined : await githubToken()) };
    const sources = options.sources ?? loadSources();
    const base = readDataset(options.dir || options.repo ? dir : activeDir(dir)) ?? { records: [], index: { jobs: {} } };

    const isSource = !options.source || sources.some((s) => s.id === options.source);
    if (!isSource && !options.source!.startsWith('@')) throw new Error(`unknown source "${options.source}"`);
    const plan = await planJobs(ctx, sources);
    const kindsOfJob = new Map<string, Set<Kind>>();
    for (const r of base.records) {
      let set = kindsOfJob.get(r.provenance.job);
      if (!set) kindsOfJob.set(r.provenance.job, (set = new Set()));
      set.add(r.kind);
    }
    const jobs = select(plan, selector, kindsOfJob);
    if (!jobs.length) throw new Error('nothing matches that source and kind');
    state.total = jobs.length;
    save(true);

    // Finished jobs are kept here, so an interrupted run continues where it stopped.
    const staging = join(cache, 'staging', createHash('sha1').update(`${dir}|${selector.source}|${selector.kind}`).digest('hex').slice(0, 12));
    mkdirSync(staging, { recursive: true });
    const stagingFile = (job: Job) => join(staging, createHash('sha1').update(job.id).digest('hex') + '.json');

    const pageCache = mergeCaches(readPages(SHIPPED_DIR), readPages(dir));
    /** Looks up pages and images of items not asked about before, within a time limit of its own. */
    const addPages = async (records: CatalogRecord[], old: CatalogRecord[]) => {
      const minutes = Number(process.env.FRONTEND_SOURCES_IMAGE_MINUTES ?? 60);
      const known = new Set(records.map((r) => r.id));
      await lookUp(records, [...records, ...old.filter((r) => !known.has(r.id))], pageCache, {
        fetch: options.fetch ?? createFetcher({ maxRequests: 80_000, pauseMs: 250 }),
        deadline: Date.now() + minutes * 60_000,
        onProgress: (done, total) => {
          state.pages = { done, total };
          save();
        },
        save: () => writeCache(dir, pageCache),
      });
      writeCache(dir, pageCache);
    };

    const results: JobResult[] = [];
    const queue = [...jobs];
    const worker = async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const file = stagingFile(job);
        let result: JobResult | undefined;
        try {
          if (Date.now() - statSync(file).mtimeMs < RESUME_MS) result = JSON.parse(readFileSync(file, 'utf8'));
        } catch {
          // Not done yet.
        }
        if (!result) {
          try {
            const records = await job.run(ctx);
            const bad = records.map((r) => invalid(r) && `${r.id}: ${invalid(r)}`).find(Boolean);
            result = bad ? { id: job.id, source: job.source, error: { message: `invalid record ${bad}` } } : { id: job.id, source: job.source, records };
          } catch (e) {
            result = { id: job.id, source: job.source, error: { message: (e as Error).message, refused: e instanceof FetchError && e.refused } };
          }
          // Running out of the request budget is not a result; try that job again next time.
          if (!/request limit/.test(result.error?.message ?? '')) writeJson(file, result);
        }
        results.push(result);
        state.done++;
        save();
      }
    };
    await Promise.all(Array.from({ length: options.concurrency ?? 32 }, worker));
    results.sort((a, b) => (a.id < b.id ? -1 : 1));

    await addPages(results.flatMap((r) => r.records ?? []), base.records);
    const docsCache: DocsCache = mergeDocs(readDocs(SHIPPED_DIR), readDocs(dir));
    const hadDocs = Object.keys(docsCache).filter((id) => docsCache[id]!.url);
    const docs = await lookUpDocs(ctx, results.flatMap((r) => r.records ?? []), docsCache, {
      deadline: Date.now() + Number(process.env.FRONTEND_SOURCES_IMAGE_MINUTES ?? 60) * 60_000,
      onProgress: (done, total) => {
        state.docs = { done, total };
        save();
      },
      save: () => writeDocs(dir, docsCache),
    });
    const byHand = loadOffers();
    for (const r of results) if (r.records) r.records = applyOffers(apply(r.records, pageCache), docsCache, byHand, sources);
    // A caller that passes its own source subset is a partial update, not the whole catalog.
    const full = !options.source && !options.kind && !options.sources && plan.complete;
    const merged = merge(base.records, base.index.jobs, results, state.startedAt, full ? new Set(plan.jobs.map((j) => j.id)) : undefined);
    if (base.records.length > 100 && full && merged.records.length < base.records.length / 2) {
      throw new Error(`refusing to replace ${base.records.length} records with ${merged.records.length}`);
    }
    writeDataset(dir, merged.records, merged.jobs, state.startedAt);
    rmSync(staging, { recursive: true, force: true });
    // Ready the search database now, so that the next search does not wait for it.
    if (!options.repo && !options.dir) await ensureDb(activeDir(dir)).catch(() => {});
    // Where meaning search is installed, the new and changed records get their vectors.
    let embedded: number | undefined;
    if (!options.repo && !options.dir && existsSync(vectorFile()) && !unavailable()) {
      try {
        const { embedRecords } = await import('./semantic.js');
        embedded = (await embedRecords(activeDir(dir), (done, total) => {
          state.embedding = { done, total };
          save();
        })).embedded;
      } catch (e) {
        state.embedError = (e as Error).message;
      }
    }

    const { report } = merged;
    state.finishedAt = (options.now ?? (() => new Date()))().toISOString();
    state.report = {
      docs: { checked: docs.checked, found: docs.found, gone: hadDocs.filter((id) => !docsCache[id]!.url).slice(0, 20) },
      added: report.added.length,
      changed: report.changed.length,
      removed: report.removed.length,
      failed: report.failed.length,
      records: merged.records.length,
      embedded,
      requests: 'requests' in fetch ? (fetch as ReturnType<typeof createFetcher>).requests() : 0,
      seconds: Math.round((Date.parse(state.finishedAt) - Date.parse(state.startedAt)) / 1000),
      examples: { added: report.added.slice(0, 10), changed: report.changed.slice(0, 10), removed: report.removed.slice(0, 10), failed: report.failed.slice(0, 10) },
    };
    save(true);
    return state;
  } catch (e) {
    state.finishedAt = new Date().toISOString();
    state.error = (e as Error).message;
    save(true);
    throw e;
  } finally {
    release();
  }
}
