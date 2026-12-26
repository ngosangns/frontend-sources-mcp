// How many of the tasks in test/search/tasks.json (or --set heldout) have an expected record in the top 10.
//   node scripts/eval-search.mjs [--mode text|meaning|both] [--data dir] [--set heldout] [--verbose] [--count]
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { catalogLoader } from '../dist/search.js';
import { createSemantic } from '../dist/semantic.js';
import { SHIPPED_DIR } from '../dist/store.js';

const { values } = parseArgs({ options: { mode: { type: 'string' }, data: { type: 'string' }, verbose: { type: 'boolean' }, count: { type: 'boolean' }, set: { type: 'string' } } });
const tasks = JSON.parse(readFileSync(new URL(`../test/search/${values.set ?? 'tasks'}.json`, import.meta.url), 'utf8'));
const catalog = await catalogLoader(() => values.data ?? SHIPPED_DIR)();
const semantic = createSemantic();

const fits = (r, e) => {
  const text = [r.id, r.name, r.title, r.description, r.category, ...(r.tags ?? []), r.attributes?.catalogNote].filter(Boolean).join(' | ');
  return (!e.id || new RegExp(e.id, 'i').test(r.id)) && (!e.kind || new RegExp(`^(${e.kind})$`).test(r.kind)) && (e.all ?? []).every((x) => new RegExp(x, 'i').test(text));
};

if (values.count) {
  const all = catalog.db.prepare('SELECT json FROM records').all().map((row) => JSON.parse(row.json));
  for (const t of tasks) console.log(all.filter((r) => fits(r, t.expect)).length, t.query);
  process.exit();
}

const groups = {};
const times = [];
let found = 0, reciprocal = 0;
for (const t of tasks) {
  const start = performance.now();
  const out = await semantic.find(catalog, { text: t.query, ...t.args, ...(values.mode ? { mode: values.mode } : {}) });
  times.push(performance.now() - start);
  const rank = out.results.findIndex((x) => fits(catalog.get(x.id), t.expect)) + 1;
  const g = (groups[t.group] ??= [0, 0]);
  g[1]++;
  if (rank) { g[0]++; found++; reciprocal += 1 / rank; }
  if (values.verbose) console.log(rank || 'MISS', `[${t.group}]`, t.query, rank ? '' : `→ ${out.results.slice(0, 3).map((x) => x.id).join(', ')} (${out.total})`);
}
times.sort((a, b) => a - b);
console.log(`found in top 10: ${found}/${tasks.length}, mean reciprocal rank ${(reciprocal / tasks.length).toFixed(3)}`);
console.log(Object.entries(groups).map(([g, [a, b]]) => `${g} ${a}/${b}`).join(', '));
console.log(`time per search ms: median ${times[times.length >> 1].toFixed(0)}, p95 ${times[Math.floor(times.length * 0.95)].toFixed(0)}, max ${times.at(-1).toFixed(0)}`);
