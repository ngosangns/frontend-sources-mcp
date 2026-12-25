import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Context } from './adapters/context.js';
import { planJobs, type Job, type Plan } from './jobs.js';
import { acquireLock } from './lock.js';
import { merge, type JobResult, type Report } from './merge.js';
import { FetchError, createFetcher, type Fetcher } from './net/http.js';
import { SHIPPED_DIR, activeDir, invalid, loadSources, readDataset, userDir, writeDataset } from './store.js';
import type { Kind, Source } from './types.js';

export interface Selector { source?: string; kind?: Kind }

export interface UpdateState {
  pid: number;
  selector: Selector;
  startedAt: string;
  finishedAt?: string;
  done: number;
  total: number;
  error?: string;
  report?: { added: number; changed: number; removed: number; failed: number; records: number; requests: number; seconds: number; examples: Report };
}

export interface UpdateOptions extends Selector {
  /** Write the repository's own data/ instead of the user's data folder. */
  repo?: boolean;
  dir?: string;
  sources?: Source[];
  fetch?: Fetcher;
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

export function readState(dir: string): UpdateState | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, 'update-state.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

function writeJson(path: string, value: unknown) {
  writeFileSync(`${path}.tmp`, JSON.stringify(value));
  renameSync(`${path}.tmp`, path);
}

const RESUME_MS = 6 * 3600_000;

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
    const ctx: Context = { fetch, now: state.startedAt, githubToken: options.fetch ? undefined : await githubToken() };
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

    const full = !options.source && !options.kind && plan.complete;
    const merged = merge(base.records, base.index.jobs, results, state.startedAt, full ? new Set(plan.jobs.map((j) => j.id)) : undefined);
    if (base.records.length > 100 && full && merged.records.length < base.records.length / 2) {
      throw new Error(`refusing to replace ${base.records.length} records with ${merged.records.length}`);
    }
    writeDataset(dir, merged.records, merged.jobs, state.startedAt);
    rmSync(staging, { recursive: true, force: true });

    const { report } = merged;
    state.finishedAt = (options.now ?? (() => new Date()))().toISOString();
    state.report = {
      added: report.added.length,
      changed: report.changed.length,
      removed: report.removed.length,
      failed: report.failed.length,
      records: merged.records.length,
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
