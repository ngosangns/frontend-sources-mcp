#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { Busy } from './lock.js';
import { KINDS, type Kind } from './types.js';

const USAGE = `frontend-sources-mcp [serve]                      start the MCP server on stdio
frontend-sources-mcp update [--source id|@registry] [--kind ${KINDS.join('|')}] [--repo]
    fetch the sources again. --repo writes the package's own data/ folder; default is the user data folder
    (FRONTEND_SOURCES_DATA_DIR, else ~/.local/share/frontend-sources-mcp).`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { source: { type: 'string' }, kind: { type: 'string' }, repo: { type: 'boolean' }, dir: { type: 'string' }, minutes: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
});
const command = positionals[0] ?? 'serve';

if (values.help || !['serve', 'update', 'images', 'index'].includes(command)) {
  console.log(USAGE);
} else if (command === 'serve') {
  // Loaded per command, to keep the server small.
  (await import('./server.js')).serve();
} else if (command === 'index') {
  const { buildDb } = await import('./db.js');
  const { activeDir } = await import('./store.js');
  console.log(buildDb(values.dir ?? activeDir()));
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
