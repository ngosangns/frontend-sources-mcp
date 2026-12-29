import type { CatalogRecord, JobState } from './types.js';

export interface JobResult { id: string; source: string; records?: CatalogRecord[]; error?: { message: string; refused?: boolean } }

export interface Report {
  added: string[];
  changed: string[];
  removed: string[];
  failed: { job: string; reason: string; kept: number }[];
}

export interface Merged { records: CatalogRecord[]; jobs: Record<string, JobState>; report: Report }

// Numbers that move by themselves do not make a record "changed".
const signature = (r: CatalogRecord) =>
  JSON.stringify(r, (k, v) => (k === 'fetchedAt' || k === 'popularity' || k === 'stars' || k === 'views' || k === 'checked' || k === 'bytes' ? undefined : v));

const content = (r: CatalogRecord) => JSON.stringify(r, (k, v) => (k === 'fetchedAt' || k === 'checked' ? undefined : v));

const stale = (r: CatalogRecord, why: string): CatalogRecord => ({ ...r, status: 'stale', statusReason: why.slice(0, 600) });
const hasData = (r: CatalogRecord) => r.status === 'ok' || r.status === 'stale';

/** A source record that was only partly read keeps what the last good read had for the missing parts. */
function carryOver(fresh: CatalogRecord, old: CatalogRecord): CatalogRecord {
  if (!hasData(old)) return fresh;
  if (!hasData(fresh)) return stale(old, fresh.statusReason ?? 'fetch failed');
  if (!fresh.attributes?.fetchErrors) return fresh;
  let used = false;
  const fill = <T extends object>(a: T | undefined, b: T | undefined): T | undefined => {
    if (!b) return a;
    const out: any = { ...a };
    for (const [k, v] of Object.entries(b)) {
      if (out[k] === undefined && k !== 'fetchErrors') {
        out[k] = v;
        used = true;
      }
    }
    return out;
  };
  const merged = fill(fresh, old)!;
  merged.attributes = fill(fresh.attributes, old.attributes);
  merged.links = fill(fresh.links, old.links)!;
  for (const type of ['og', 'social'] as const) {
    const image = old.images?.find((i) => i.type === type);
    if (image && !merged.images?.some((i) => i.type === type)) {
      merged.images = [...(merged.images ?? []), image];
      used = true;
    }
  }
  return used ? stale(merged, fresh.statusReason ?? 'partly read') : fresh;
}

/**
 * Applies the results of the jobs that ran to the previous data. Records of jobs that did not run are kept.
 * A failed or half-empty job keeps its old records, marked stale.
 * `planned` is the full list of jobs that exist now; pass it only when it is complete, to drop vanished ones.
 */
export function merge(oldRecords: CatalogRecord[], oldJobs: Record<string, JobState>, results: JobResult[], now: string, planned?: Set<string>): Merged {
  const previous = new Map<string, CatalogRecord[]>();
  for (const r of oldRecords) {
    let list = previous.get(r.provenance.job);
    if (!list) previous.set(r.provenance.job, (list = []));
    list.push(r);
  }
  const next = new Map(previous);
  const jobs: Record<string, JobState> = { ...oldJobs };
  const report: Report = { added: [], changed: [], removed: [], failed: [] };

  for (const result of results) {
    const old = previous.get(result.id) ?? [];
    let records = result.records;
    let why = result.error?.message;
    if (records && !result.id.startsWith('source:') && old.length && (records.length === 0 || (old.length >= 10 && records.length < old.length / 2))) {
      why = `only ${records.length} of the previous ${old.length} items`;
      records = undefined;
    }
    if (!records) {
      why ??= 'failed';
      next.set(result.id, old.map((r) => stale(r, why!)));
      jobs[result.id] = { source: result.source, status: old.length ? 'stale' : result.error?.refused ? 'blocked' : 'error', reason: why.slice(0, 300), fetchedAt: old.length ? (oldJobs[result.id]?.fetchedAt ?? now) : now, count: old.length };
      report.failed.push({ job: result.id, reason: why.slice(0, 200), kept: old.length });
      continue;
    }
    if (result.id.startsWith('source:')) {
      const before = new Map(old.map((r) => [r.id, r]));
      records = records.map((r) => (before.has(r.id) ? carryOver(r, before.get(r.id)!) : r));
      const bad = records.find((r) => r.status !== 'ok');
      if (bad) report.failed.push({ job: result.id, reason: (bad.statusReason ?? bad.status).slice(0, 200), kept: old.length });
      jobs[result.id] = { source: result.source, status: bad?.status ?? 'ok', reason: bad?.statusReason?.slice(0, 300), fetchedAt: now, count: records.length };
    } else {
      jobs[result.id] = { source: result.source, status: 'ok', fetchedAt: now, count: records.length };
    }
    // An unchanged record keeps its fetchedAt, so an update only rewrites what moved.
    const same = new Map(old.map((r) => [r.id, r]));
    next.set(result.id, records.map((r) => {
      const prior = same.get(r.id);
      if (!prior || content(prior) !== content(r)) return r;
      return r.offers ? { ...prior, offers: r.offers } : prior;
    }));
  }

  if (planned) {
    for (const id of next.keys()) if (!planned.has(id)) next.delete(id);
    for (const id of Object.keys(jobs)) if (!planned.has(id)) delete jobs[id];
  }

  const byId = new Map<string, CatalogRecord>();
  for (const list of next.values()) for (const r of list) if (!byId.has(r.id)) byId.set(r.id, r);
  const before = new Map(oldRecords.map((r) => [r.id, r]));
  for (const [id, r] of byId) {
    const old = before.get(id);
    if (!old) report.added.push(id);
    else if (old !== r && signature(old) !== signature(r)) report.changed.push(id);
  }
  for (const id of before.keys()) if (!byId.has(id)) report.removed.push(id);
  return { records: [...byId.values()], jobs, report };
}
