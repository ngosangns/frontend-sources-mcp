// Property tests for merge(): a failed or half-empty job keeps its old records (marked stale),
// jobs that did not run are untouched, a full plan drops vanished jobs, and the report counts
// added/changed/removed against the previous data. Run with `npm run formal`.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { merge, type JobResult } from '../src/merge.js';
import type { CatalogRecord, JobState, Status } from '../src/types.js';

const now = '2026-03-01T00:00:00.000Z';
const rec = (id: string, job: string, over: Partial<CatalogRecord> = {}): CatalogRecord => ({
  id,
  name: id.split('/').pop() ?? id,
  description: `description of ${id}`,
  kind: 'component',
  source: 'src',
  links: { page: `https://example.test/${id}` },
  status: 'ok',
  fetchedAt: '2026-01-01T00:00:00.000Z',
  provenance: { adapter: 'x', job },
  ...over,
});

const sig = (r: CatalogRecord) =>
  JSON.stringify(r, (k, v) => (k === 'fetchedAt' || k === 'popularity' || k === 'stars' || k === 'views' ? undefined : v));

type OldJob = { kind: 'source' | 'items' | 'registry'; id: string; records: CatalogRecord[]; job?: JobState };

const oldJobsArb: fc.Arbitrary<OldJob[]> = fc
  .integer({ min: 1, max: 4 })
  .chain((n) =>
    fc
      .array(
        fc.record({
          kind: fc.constantFrom('source' as const, 'items' as const, 'registry' as const),
          count: fc.integer({ min: 0, max: 12 }),
          status: fc.constantFrom<Status>('ok', 'stale', 'blocked', 'error'),
          refused: fc.boolean(),
        }),
        { minLength: n, maxLength: n },
      )
      .map((defs) =>
        defs.map((d, i) => {
          const id = d.kind === 'source' ? `source:s${i}` : d.kind === 'items' ? `items:s${i}` : `registry:@r${i}`;
          const records = Array.from({ length: d.count }, (_, k) =>
            rec(`${id}#${k}`, id, { fetchedAt: `2026-01-0${(k % 9) + 1}T00:00:00.000Z` }),
          );
          const job: JobState | undefined = d.count || d.status !== 'ok'
            ? { source: `s${i}`, status: d.status, ...(d.status === 'ok' ? {} : { reason: 'old reason' }), fetchedAt: '2026-01-01T00:00:00.000Z', count: d.count }
            : undefined;
          return { kind: d.kind, id, records, job };
        }),
      ),
  );

type ResultDef = { target: number; mode: 'success' | 'empty' | 'error' | 'refused'; mutate: boolean; newCount: number; status: 'ok' | 'blocked' | 'error' };

const resultsArb = fc
  .tuple(
    fc.array(
      fc.record({
        target: fc.integer({ min: 0, max: 3 }),
        mode: fc.constantFrom('success' as const, 'empty' as const, 'error' as const, 'refused' as const),
        mutate: fc.boolean(),
        newCount: fc.integer({ min: 0, max: 4 }),
      }),
      { maxLength: 4 },
    ),
    fc.boolean(),
  )
  .map(([defs, addNew]) => ({ defs, addNew }));

describe('merge properties', () => {
  it('conserves old records on failed jobs, applies results, drops unplanned jobs only when a plan is given, and reports exact counts', () => {
    fc.assert(
      fc.property(oldJobsArb, resultsArb, (old, { defs, addNew }) => {
        const oldRecords: CatalogRecord[] = old.flatMap((j) => j.records);
        const oldJobs: Record<string, JobState> = {};
        for (const j of old) {
          if (j.job) oldJobs[j.id] = j.job;
          else if (j.records.length) oldJobs[j.id] = { source: 's', status: 'ok', fetchedAt: '2026-01-01T00:00:00.000Z', count: j.records.length };
        }
        // Build results over existing jobs (keeping the last definition per target job).
        const perTarget = new Map<number, ResultDef>();
        defs.forEach((d, i) => {
          const target = d.target % old.length;
          perTarget.set(target, {
            target,
            mode: d.mode,
            mutate: d.mutate,
            newCount: d.newCount,
            status: d.mode === 'success' && addNew && i === 0 ? 'ok' : 'ok',
          });
        });
        const results: JobResult[] = [];
        const touched = new Set<string>();
        for (const [target, d] of perTarget) {
          const job = old[target]!;
          touched.add(job.id);
          if (d.mode === 'error' || d.mode === 'refused') {
            results.push({ id: job.id, source: 's', error: { message: 'BOOM', refused: d.mode === 'refused' } });
          } else {
            const kept = d.mode === 'empty' ? [] : job.records.slice(0, Math.max(0, job.records.length - d.newCount));
            const records = kept.map((r) => (d.mutate ? { ...r, description: `changed ${r.description}`, fetchedAt: now } : { ...r, fetchedAt: now }));
            if (d.mode !== 'empty' && d.newCount > 0) {
              for (let k = 0; k < d.newCount; k++) records.push(rec(`${job.id}#new${k}`, job.id, { fetchedAt: now }));
            }
            if (d.mode === 'empty') results.push({ id: job.id, source: 's', records: [] });
            else results.push({ id: job.id, source: 's', records });
          }
        }
        if (addNew && !old.some((j) => j.id === 'items:brand-new')) {
          results.push({ id: 'items:brand-new', source: 'new', records: [rec('items:brand-new#0', 'items:brand-new', { fetchedAt: now }), rec('items:brand-new#1', 'items:brand-new', { fetchedAt: now })] });
        }
        const runFullPlan = addNew;
        const planned = runFullPlan ? new Set([...old.map((j) => j.id), 'items:brand-new']) : undefined;
        const out = merge(oldRecords, oldJobs, results, now, planned);
        const byJob = new Map<string, CatalogRecord[]>();
        for (const r of out.records) {
          const list = byJob.get(r.provenance.job) ?? [];
          list.push(r);
          byJob.set(r.provenance.job, list);
        }
        // Unique ids in, unique ids out.
        expect(new Set(out.records.map((r) => r.id)).size).toBe(out.records.length);

        for (const job of old) {
          const result = results.find((r) => r.id === job.id);
          const oldList = job.records;
          if (planned && !planned.has(job.id)) {
            expect(byJob.get(job.id)).toBeUndefined();
            expect(out.jobs[job.id]).toBeUndefined();
            continue;
          }
          if (!result) {
            // A job that did not run is untouched.
            expect(byJob.get(job.id) ?? []).toEqual(oldList);
            if (out.jobs[job.id]) expect(out.jobs[job.id]).toEqual(oldJobs[job.id]);
            continue;
          }
          const failed =
            result.error !== undefined ||
            (result.records !== undefined && !result.id.startsWith('source:') && oldList.length > 0 &&
              (result.records.length === 0 || (oldList.length >= 10 && result.records.length < oldList.length / 2)));
          if (failed) {
            const kept = byJob.get(job.id) ?? [];
            expect(kept.map((r) => r.id)).toEqual(oldList.map((r) => r.id));
            if (oldList.length) {
              for (const r of kept) {
                expect(r.status).toBe('stale');
                expect(r.statusReason).toBeTruthy();
              }
              expect(out.jobs[job.id]).toMatchObject({ status: 'stale', count: oldList.length });
            } else {
              expect(kept).toEqual([]);
              expect(out.jobs[job.id]).toMatchObject({ status: result.error?.refused ? 'blocked' : 'error', count: 0 });
            }
            expect(out.report.failed.some((f) => f.job === job.id && f.kept === oldList.length)).toBe(true);
          } else {
            const nowList = byJob.get(job.id) ?? [];
            if (result.id.startsWith('source:') && result.records!.length > 0) {
              expect(nowList).toHaveLength(result.records!.length);
              const fresh = result.records![0]!;
              const before = oldList[0];
              if (before && fresh.status !== 'ok' && fresh.status !== 'stale') {
                // A failed source refresh keeps what was good before, marked stale.
                expect(nowList[0]).toMatchObject({ id: before.id, status: 'stale' });
                expect(out.jobs[job.id]?.status).toBe('stale');
              } else if (before && fresh.attributes?.fetchErrors) {
                expect(nowList[0]).toMatchObject({ id: fresh.id, status: 'stale' });
                expect(nowList[0]!.description).toBe(fresh.description ?? before.description);
              } else {
                expect(nowList[0]!.id).toBe(fresh.id);
                expect(out.jobs[job.id]?.status).toBe(fresh.status);
              }
            } else {
              expect(nowList.map((r) => r.id).sort()).toEqual(result.records!.map((r) => r.id).sort());
              expect(out.jobs[job.id]).toMatchObject({ status: 'ok', count: result.records!.length });
              // Objects unchanged except fetchedAt keep their previous identity.
              for (const r of nowList) {
                const prev = oldList.find((x) => x.id === r.id);
                if (prev && JSON.stringify({ ...prev, fetchedAt: 0 }) === JSON.stringify({ ...r, fetchedAt: 0 })) {
                  expect(r).toBe(prev);
                }
              }
            }
          }
        }
        // Brand-new job and records.
        if (addNew && !old.some((j) => j.id === 'items:brand-new')) {
          expect((byJob.get('items:brand-new') ?? []).map((r) => r.id).sort()).toEqual(['items:brand-new#0', 'items:brand-new#1']);
          expect(out.jobs['items:brand-new']).toMatchObject({ status: 'ok', count: 2 });
        }
        // Report matches the difference between old and new by signature.
        const before = new Map(oldRecords.map((r) => [r.id, r]));
        const after = new Map(out.records.map((r) => [r.id, r]));
        const added = [...after.keys()].filter((id) => !before.has(id)).sort();
        const removed = [...before.keys()].filter((id) => !after.has(id)).sort();
        const changed = [...after.keys()]
          .filter((id) => before.has(id) && sig(before.get(id)!) !== sig(after.get(id)!))
          .sort();
        expect(out.report.added.slice().sort()).toEqual(added);
        expect(out.report.removed.slice().sort()).toEqual(removed);
        expect(out.report.changed.slice().sort()).toEqual(changed);
        // No duplicates across the output ids.
        for (const id of after.keys()) expect(before.has(id) || out.report.added.includes(id)).toBe(true);
      }),
      { numRuns: 250 },
    );
  });

  it('a failed refresh of a source record keeps the good parts and fills missing fields from the old one', () => {
    const id = 'source:s';
    const old = rec(id, id, {
      title: 'Old title',
      description: 'Old description',
      attributes: { stars: 10, package: 'old' },
      links: { page: 'https://old.test', repo: 'https://github.com/a/b' },
      images: [{ url: 'https://old.test/og.png', type: 'og' }],
    });
    const fresh: CatalogRecord = {
      id,
      name: id,
      title: 'New title',
      kind: 'component',
      source: 'src',
      status: 'ok',
      statusReason: 'partly read (page: timeout)',
      attributes: { fetchErrors: { page: 'timeout' } },
      links: {},
      fetchedAt: now,
      provenance: { adapter: 'source', job: id },
    };
    const out = merge([old], { [id]: { source: 's', status: 'ok', fetchedAt: '2026-01-01T00:00:00Z', count: 1 } }, [{ id, source: 's', records: [fresh] }], now);
    const kept = out.records[0]!;
    expect(kept.status).toBe('stale');
    expect(kept.statusReason).toContain('partly read');
    expect(kept.title).toBe('New title');
    expect(kept.description).toBe('Old description');
    expect(kept.attributes).toMatchObject({ stars: 10, package: 'old', fetchErrors: { page: 'timeout' } });
    expect(kept.links).toMatchObject({ page: 'https://old.test', repo: 'https://github.com/a/b' });
    expect(kept.images).toEqual([{ url: 'https://old.test/og.png', type: 'og' }]);
    expect(out.jobs[id]?.status).toBe('stale');
    expect(out.report.failed.some((f) => f.job === id)).toBe(true);

    const failed = { ...old, status: 'error' as const, statusReason: 'HTTP 500' };
    const out2 = merge([old], {}, [{ id, source: 's', records: [failed] }], now);
    expect(out2.records[0]).toMatchObject({ id, status: 'stale', description: 'Old description' });
    expect(out2.records[0]!.statusReason).toContain('HTTP 500');
  });

  it('an unchanged record keeps its fetchedAt and a change only in stars is not reported as changed', () => {
    const id = 'items:s';
    const old = rec(`${id}#0`, id, { attributes: { stars: 5 }, fetchedAt: 'old' });
    const same = { ...old, fetchedAt: now };
    const starred = { ...old, attributes: { stars: 99 }, fetchedAt: now };
    const r1 = merge([old], {}, [{ id, source: 's', records: [same] }], now);
    expect(r1.records[0]).toBe(old);
    expect(r1.report.changed).toEqual([]);
    const r2 = merge([old], {}, [{ id, source: 's', records: [starred] }], now);
    expect(r2.records[0]!.attributes).toEqual({ stars: 99 });
    expect(r2.report.changed).toEqual([]);
  });

  it('the half-empty threshold is strict: 10 old needs at least half kept, fewer than 10 can shrink', () => {
    const id = 'items:s';
    const make = (n: number) => Array.from({ length: n }, (_, i) => rec(`${id}#${i}`, id));
    const ten = make(10);
    const half = merge(ten, {}, [{ id, source: 's', records: ten.slice(0, 5) }], now);
    expect(half.records).toHaveLength(5);
    expect(half.records.every((r) => r.status === 'ok')).toBe(true);
    const underHalf = merge(ten, {}, [{ id, source: 's', records: ten.slice(0, 4) }], now);
    expect(underHalf.records).toHaveLength(10);
    expect(underHalf.records.every((r) => r.status === 'stale')).toBe(true);
    const nine = make(9);
    const shrink = merge(nine, {}, [{ id, source: 's', records: [] }], now);
    expect(shrink.records).toHaveLength(9);
    expect(shrink.jobs[id]).toMatchObject({ status: 'stale' });
    const small = merge(make(9), {}, [{ id, source: 's', records: make(9).slice(0, 1) }], now);
    expect(small.records).toHaveLength(1);
    expect(small.jobs[id]).toMatchObject({ status: 'ok', count: 1 });
  });
});
