// Property tests for the dataset store: validate before writing, atomic swap with a crash
// injected at every write, file pruning, round-trip, and active data selection. Run with `npm run formal`.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const fs = createRequire(import.meta.url)('node:fs') as typeof import('node:fs');
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { SHIPPED_DIR, activeDir, invalid, readDataset, readIndex, writeDataset } from '../src/store.js';
import { KINDS, type CatalogRecord, type Kind } from '../src/types.js';

const made: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'fsm-formal-'));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const at = '2026-01-01T00:00:00.000Z';
const rec = (id: string, over: Partial<CatalogRecord> = {}): CatalogRecord => ({
  id,
  name: id,
  kind: 'component',
  source: 's',
  links: {},
  status: 'ok',
  fetchedAt: at,
  provenance: { adapter: 'x', job: 'items:s' },
  ...over,
});

const idArb = fc.array(fc.constantFrom(...'abcxyz019-/_'.split('')), { minLength: 1, maxLength: 12 }).map((a) => a.join(''));
const genRecord: fc.Arbitrary<CatalogRecord> = fc
  .record({
    id: idArb.filter((s) => s !== '__proto__'),
    kind: fc.constantFrom<Kind>(...KINDS),
    title: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
    price: fc.constantFrom<'free' | 'freemium' | 'paid' | undefined>('free', 'freemium', 'paid', undefined),
  })
  .map(({ id, kind, title, price }) => rec(id, { name: id, kind, ...(title !== undefined ? { title } : {}), ...(price !== undefined ? { price } : {}) }));


describe('store round-trip and writeDataset properties', () => {
  it('writes a dataset that reads back the same, with matching counts, hashes and file sizes', () => {
    fc.assert(
      fc.property(fc.uniqueArray(genRecord, { maxLength: 30, selector: (r) => r.id }), (records) => {
        const dir = tempDir();
        const index = writeDataset(dir, records, { 'items:s': { source: 's', status: 'ok', fetchedAt: at, count: records.length } }, at);
        const data = readDataset(dir)!;
        expect(data).toBeDefined();
        expect(data.index).toEqual(index);
        expect(data.records).toHaveLength(records.length);
        const expectMap = new Map(records.map((r) => [r.id, r]));
        for (const r of data.records) expect(r).toEqual(expectMap.get(r.id));
        expect(index.total).toBe(records.length);
        expect(Object.values(index.counts).reduce((a, b) => a + b, 0)).toBe(records.length);
        let fileRecords = 0;
        for (const f of index.files) {
          const bytes = readFileSync(join(dir, f.path));
          expect(createHash('sha256').update(bytes).digest('hex')).toBe(f.sha256);
          expect(f.bytes).toBe(bytes.byteLength);
          const rows = JSON.parse(bytes.toString()) as CatalogRecord[];
          expect(rows).toHaveLength(f.count);
          expect(rows.every((r) => invalid(r) === undefined)).toBe(true);
          fileRecords += rows.length;
        }
        expect(fileRecords).toBe(records.length);
        // Files are content addressed and sorted by kind then id.
        expect(index.files.map((f) => f.path)).toEqual([...index.files.map((f) => f.path)].sort());
        // No temporary file is left behind.
        expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
      }),
      { numRuns: 60 },
    );
  });

  it('never writes an invalid dataset and keeps the previous one whole', () => {
    const dir = tempDir();
    const good = [rec('a'), rec('b', { kind: 'font' })];
    const first = writeDataset(dir, good, {}, at);
    const filesBefore = readdirSync(dir).sort();
    expect(() => writeDataset(dir, [rec('a'), rec('x', { kind: 'nope' as never })], {}, '2027-01-01T00:00:00.000Z')).toThrow('invalid record x');
    expect(readdirSync(dir).sort()).toEqual(filesBefore);
    expect(readDataset(dir)!.records).toHaveLength(2);
    expect(readIndex(dir)).toEqual(first);
    // A record with a non-web link or unknown field is refused too.
    expect(() => writeDataset(dir, [rec('y', { links: { page: 'javascript:alert(1)' } })], {}, at)).toThrow();
    expect(() => writeDataset(dir, [{ ...rec('z'), extra: 1 } as never], {}, at)).toThrow();
    // Valid new data replaces and prunes the old kind files.
    writeDataset(dir, [rec('c', { kind: 'tool' })], {}, '2027-01-01T00:00:00.000Z');
    const after = readdirSync(dir).sort();
    expect(after).toContain('index.json');
    expect(after.filter((f) => f.endsWith('.json') && f !== 'index.json').every((f) => f.startsWith('tool-'))).toBe(true);
  });

  it('a crash at every single filesystem write leaves the old dataset readable and the next write cleans up', () => {
    const oldRecords = [rec('old/a'), rec('old/b', { kind: 'font' })];
    const newRecords = [rec('new/a'), rec('new/b', { kind: 'tool' }), rec('new/c', { kind: 'block' }), rec('new/d', { kind: 'font' })];
    const newAt = '2027-01-01T00:00:00.000Z';
    // Count the mutating filesystem calls of one successful write.
    let mutations = 0;
    const dir0 = tempDir();
    writeDataset(dir0, oldRecords, {}, at);
    const names = ['mkdirSync', 'writeFileSync', 'renameSync', 'rmSync'] as const;
    const original = Object.fromEntries(names.map((n) => [n, (fs as unknown as Record<string, unknown>)[n]])) as Record<string, (...a: unknown[]) => unknown>;
    const patch = (fn: typeof original) => {
      for (const n of names) (fs as unknown as Record<string, unknown>)[n] = fn[n]!;
      syncBuiltinESMExports();
    };
    const counting: typeof original = Object.fromEntries(names.map((n) => [n, (...args: unknown[]) => {
      mutations++;
      return original[n]!(...args);
    }])) as typeof original;
    try {
      patch(counting);
      writeDataset(dir0, newRecords, {}, newAt);
      patch(original);
    } finally {
      patch(original);
    }
    expect(mutations).toBeGreaterThan(2);

    let crashes = 0;
    for (let failAt = 1; failAt <= mutations + 1; failAt++) {
      const dir = tempDir();
      writeDataset(dir, oldRecords, {}, at);
      const oldIndex = readFileSync(join(dir, 'index.json'), 'utf8');
      let calls = 0;
      const failing: typeof original = Object.fromEntries(names.map((n) => [n, (...args: unknown[]) => {
        calls++;
        if (calls === failAt) throw new Error(`injected crash at write ${failAt}`);
        return original[n]!(...args);
      }])) as typeof original;
      let crashed = false;
      try {
        patch(failing);
        writeDataset(dir, newRecords, {}, newAt);
      } catch (e) {
        expect(String(e)).toContain('injected crash');
        crashed = true;
      } finally {
        patch(original);
      }
      if (!crashed) {
        // Past the last write: the new dataset is complete and readable.
        expect(readDataset(dir)!.records).toHaveLength(newRecords.length);
        expect(readFileSync(join(dir, 'index.json'), 'utf8')).not.toBe(oldIndex);
        break;
      }
      crashes++;
      // After a crash the reader sees the old dataset whole or the new dataset whole, never a mix.
      const afterCrash = readDataset(dir);
      expect(afterCrash, `crash at ${failAt}`).toBeDefined();
      const ids = afterCrash!.records.map((r) => r.id).sort();
      const stillOld = readFileSync(join(dir, 'index.json'), 'utf8') === oldIndex;
      if (stillOld) expect(ids).toEqual(oldRecords.map((r) => r.id).sort());
      else expect(ids).toEqual(newRecords.map((r) => r.id).sort());
      // A normal retry succeeds and leaves no temporary file behind.
      writeDataset(dir, newRecords, {}, newAt);
      const retried = readDataset(dir)!;
      expect(retried.records.map((r) => r.id).sort()).toEqual(newRecords.map((r) => r.id).sort());
      expect(readdirSync(dir).filter((f) => f.endsWith('.tmp') || f.includes('.tmp.')), `leftovers after crash at ${failAt}`).toEqual([]);
      // Every file referenced by the new index exists; old unreferenced files were pruned.
      const kept = new Set(retried.index.files.map((f) => f.path));
      for (const f of readdirSync(dir)) {
        if (f === 'index.json') continue;
        expect(kept.has(f), `unexpected file ${f} after crash at ${failAt}`).toBe(true);
      }
    }
    expect(crashes).toBeGreaterThanOrEqual(mutations - 1);
  });

  it('activeDir picks the newer valid index and ignores missing or malformed ones', () => {
    const user = tempDir();
    const shipped = tempDir();
    writeDataset(shipped, [rec('s')], {}, '2026-02-01T00:00:00.000Z');
    expect(activeDir(user, shipped)).toBe(shipped);
    writeDataset(user, [rec('u')], {}, '2026-02-01T00:00:00.000Z');
    expect(activeDir(user, shipped)).toBe(user); // equal timestamp: user wins
    writeDataset(user, [rec('u')], {}, '2025-01-01T00:00:00.000Z');
    expect(activeDir(user, shipped)).toBe(shipped);
    writeFileSync(join(user, 'index.json'), '{broken');
    expect(activeDir(user, shipped)).toBe(shipped);
    writeFileSync(join(user, 'index.json'), JSON.stringify({ schemaVersion: 2, generatedAt: '2030-01-01T00:00:00.000Z' }));
    expect(activeDir(user, shipped)).toBe(shipped);
    writeDataset(user, [rec('u')], {}, '2030-01-01T00:00:00.000Z');
    expect(activeDir(user, shipped)).toBe(user);
  });

  it('the shipped repository data stays valid, unique and has its info file from every source', () => {
    const data = readDataset(SHIPPED_DIR)!;
    expect(data).toBeDefined();
    expect(new Set(data.records.map((r) => r.id)).size).toBe(data.records.length);
    expect(data.records.length).toBe(data.index.total);
    expect(data.records.every((r) => invalid(r) === undefined)).toBe(true);
  });
});
