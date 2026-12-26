import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { vectorFile } from '../src/model.js';
import { buildCatalog } from '../src/search.js';
import { createSemantic } from '../src/semantic.js';
// The built copy: making vectors builds the search database in a child process, which runs dist/cli.js.
import { embedRecords } from '../dist/semantic.js';
import { writeDataset } from '../src/store.js';
import type { CatalogRecord } from '../src/types.js';
import { MODEL } from '../src/model.js';
import { tempDir } from './helpers.js';

const at = '2026-01-01T00:00:00.000Z';
const record = (id: string, description: string): CatalogRecord => ({
  id, name: id, description, kind: 'component', source: 's', links: {}, status: 'ok', fetchedAt: at, provenance: { adapter: 'x', job: 'j' },
});

/** A stand-in for the model: one direction per idea, and both languages have the same ideas. */
const IDEAS = [/drag|kéo thả/i, /price|pricing|giá/i, /tooltip|hint|chú giải/i];
const fake = (text: string) => {
  const v = new Float32Array(MODEL.dims);
  // Spread over many parts: a stored part cannot be large.
  IDEAS.forEach((idea, i) => v.fill(idea.test(text) ? 1 : 0.01, i * 64, (i + 1) * 64));
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
};
const embedMany = async (texts: string[]) => texts.map(fake);

const records = [record('sortable', 'Drag items into order'), record('price-card', 'Card with a price'), record('hint', 'Tooltip on hover'), record('popup', 'A hint in a bubble')];
const before = process.env.FRONTEND_SOURCES_DATA_DIR;
let data: string;
beforeAll(() => {
  process.env.FRONTEND_SOURCES_DATA_DIR = data = `${process.env.TMPDIR ?? '/tmp'}/fsm-semantic-${process.pid}`;
});
afterAll(async () => {
  const { rmSync } = await import('node:fs');
  rmSync(data, { recursive: true, force: true });
  if (before === undefined) delete process.env.FRONTEND_SOURCES_DATA_DIR;
  else process.env.FRONTEND_SOURCES_DATA_DIR = before;
});

describe('meaning search', () => {
  const catalog = () => buildCatalog({ dir: '', records, index: { schemaVersion: 1, generatedAt: at, total: records.length, counts: {}, files: [], jobs: {} } });
  const semantic = createSemantic(async (text) => fake(text), () => undefined);

  it('embeds only new or changed records and drops the gone ones', async () => {
    const dir = tempDir();
    writeDataset(dir, records, {}, at);
    expect(await embedRecords(dir, undefined, embedMany)).toMatchObject({ embedded: 4, removed: 0, total: 4 });
    expect(await embedRecords(dir, undefined, embedMany)).toMatchObject({ embedded: 0, removed: 0 });
    writeDataset(dir, [records[0]!, record('price-card', 'Card with a price tag'), records[2]!, records[3]!, record('new', 'Drag to upload')], {}, '2026-01-02T00:00:00.000Z');
    expect(await embedRecords(dir, undefined, embedMany)).toMatchObject({ embedded: 2, removed: 1, total: 5 });
    const store = new DatabaseSync(vectorFile());
    expect(store.prepare('SELECT count(*) AS n FROM vectors').get()!.n).toBe(5);
    store.close();
    // Back to the records for the tests below.
    writeDataset(dir, records, {}, '2026-01-03T00:00:00.000Z');
    await embedRecords(dir, undefined, embedMany);
  });

  it('finds by meaning what the words miss, and marks it', async () => {
    const out = await semantic.find(catalog(), { text: 'kéo thả sắp thứ tự' });
    expect(out.results[0]).toMatchObject({ id: 'sortable' });
    expect(out.loosened!.note).toMatch(/not exact/);
    const both = await semantic.find(catalog(), { text: 'tooltip' });
    expect(both.results[0]).toMatchObject({ id: 'hint' });
    expect(both.results[0]).not.toHaveProperty('match');
    expect(both.results.find((r) => r.id === 'popup')).toMatchObject({ match: 'meaning' });
    expect(both.loosened).toBeUndefined();
  });

  it('does not show what is far from the query, by meaning or by a stray word', async () => {
    const near = await semantic.find(catalog(), { text: 'tooltip', mode: 'meaning' });
    expect(near.results.map((r) => r.id).sort()).toEqual(['hint', 'popup']);
    // "card" is in price-card, which means nothing like the query.
    const stray = await semantic.find(catalog(), { text: 'tooltip card', mode: 'both' });
    expect(stray.results.map((r) => r.id).sort()).toEqual(['hint', 'popup']);
    const none = await semantic.find(catalog(), { text: 'zzz', kind: 'font', mode: 'meaning' });
    expect(none.results).toEqual([]);
    expect(none.loosened!.note).toBe('Nothing is close to this query.');
  });

  it('lets the caller choose words, meaning or both, and keeps filters and exclusions', async () => {
    expect((await semantic.find(catalog(), { text: 'tooltip', mode: 'text' })).results.map((r) => r.id)).toEqual(['hint']);
    expect((await semantic.find(catalog(), { text: 'giá', mode: 'meaning' })).results[0]!.id).toBe('price-card');
    expect((await semantic.find(catalog(), { text: 'drag -sortable', mode: 'meaning' })).results.map((r) => r.id)).not.toContain('sortable');
    expect((await semantic.find(catalog(), { text: 'drag', kind: 'font' })).results).toEqual([]);
  });

  it('finds records like one by their vectors', async () => {
    const out = await semantic.find(catalog(), { similar: 'sortable' });
    expect(out.results.map((r) => r.id)).not.toContain('sortable');
    expect(out.results[0]).toHaveProperty('similarity');
  });

  it('falls back to words and says so when the model is missing or fails', async () => {
    const off = await createSemantic(async (text) => fake(text), () => 'the model is not installed').find(catalog(), { text: 'tooltip' });
    expect(off.results.map((r) => r.id)).toEqual(['hint']);
    expect(off.semantic).toMatch(/meaning search is off \(the model is not installed\)/);
    const broken = createSemantic(async () => { throw new Error('boom'); }, () => undefined);
    expect((await broken.find(catalog(), { text: 'tooltip' })).semantic).toMatch(/boom/);
  });
});
