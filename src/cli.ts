#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { Busy } from './lock.js';
import { KINDS, type Kind } from './types.js';

const USAGE = `frontend-sources-mcp [serve]                      start the MCP server on stdio
frontend-sources-mcp update [--source id|@registry] [--kind ${KINDS.join('|')}] [--repo]
    fetch the sources again. --repo writes the package's own data/ folder; default is the user data folder
    (FRONTEND_SOURCES_DATA_DIR, else ~/.local/share/frontend-sources-mcp).
frontend-sources-mcp offers [--repo] [--minutes 60]
    look up only the docs feeds (llms.txt) that are due, and put offers.json on the records, without fetching the sources
frontend-sources-mcp semantic install             download the meaning-search model (about 220 MB) and embed the records
frontend-sources-mcp semantic embed               embed records that are new or changed (update does this too)`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { source: { type: 'string' }, kind: { type: 'string' }, repo: { type: 'boolean' }, dir: { type: 'string' }, schema: { type: 'string' }, minutes: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
});
const command = positionals[0] ?? 'serve';
// Names are looked up on this pool, 4 threads by default: with many hosts at once a few dead ones hold up the rest.
if (command === 'update' || command === 'offers') process.env.UV_THREADPOOL_SIZE ??= '64';

if (values.help || !['serve', 'update', 'images', 'offers', 'index', 'semantic', 'embedder'].includes(command)) {
  console.log(USAGE);
} else if (command === 'serve') {
  // Loaded per command, to keep the server small.
  (await import('./server.js')).serve();
} else if (command === 'index') {
  const { VERSION, buildDb, buildForOldServer } = await import('./db.js');
  const { activeDir } = await import('./store.js');
  // Another --schema, or none: a server from before the upgrade is asking.
  const dir = values.dir ?? activeDir();
  console.log(Number(values.schema) === VERSION ? buildDb(dir) : buildForOldServer(dir, Number(values.schema) || undefined));
} else if (command === 'embedder') {
  // Started by the server, to hold the model in a process of its own.
  await (await import('./semantic.js')).serveEmbedder();
} else if (command === 'semantic') {
  const { installModel, embedRecords } = await import('./semantic.js');
  const { activeDir } = await import('./store.js');
  const { MODEL, unavailable } = await import('./model.js');
  if (positionals[1] === 'install') await installModel((line) => console.error(line));
  else if (positionals[1] !== 'embed') {
    console.log(USAGE);
    process.exit(1);
  }
  let shown = 0;
  const result = await embedRecords(values.dir ?? activeDir(), (done, total) => {
    if (Date.now() - shown > 30_000) {
      shown = Date.now();
      console.error(`${done}/${total} records embedded`);
    }
  });
  console.log(JSON.stringify({ model: MODEL.id, ...result, off: unavailable() }));
} else if (command === 'images') {
  let shown = 0;
  const { addImages } = await import('./update.js');
  console.log(JSON.stringify(await addImages({
    repo: values.repo,
    minutes: Number(values.minutes ?? 60),
    onProgress: (done, total) => {
      if (Date.now() - shown > 30_000) {
        shown = Date.now();
        console.error(`${done}/${total} pages`);
      }
    },
  })));
} else if (command === 'offers') {
  let shown = 0;
  const { addOffers } = await import('./update.js');
  console.log(JSON.stringify(await addOffers({
    repo: values.repo,
    minutes: Number(values.minutes ?? 60),
    onProgress: (done, total) => {
      if (Date.now() - shown > 10_000) {
        shown = Date.now();
        console.error(`${done}/${total} providers`);
      }
    },
  })));
} else {
  if (values.kind && !(KINDS as readonly string[]).includes(values.kind)) throw new Error(`unknown kind ${values.kind}`);
  let shown = 0;
  const { update } = await import('./update.js');
  try {
    const state = await update({
      source: values.source,
      kind: values.kind as Kind | undefined,
      repo: values.repo,
      onProgress: (s) => {
        if (Date.now() - shown > 10_000 && s.total) {
          shown = Date.now();
          console.error(`${s.done}/${s.total} jobs`);
        }
      },
    });
    console.log(JSON.stringify(state.report, null, 1));
  } catch (e) {
    console.error(e instanceof Busy ? e.message : `update failed: ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
