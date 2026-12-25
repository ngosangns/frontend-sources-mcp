#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { Busy } from './lock.js';
import { serve } from './server.js';
import { KINDS, type Kind } from './types.js';
import { update } from './update.js';

const USAGE = `frontend-sources-mcp [serve]                      start the MCP server on stdio
frontend-sources-mcp update [--source id|@registry] [--kind ${KINDS.join('|')}] [--repo]
    fetch the sources again. --repo writes the package's own data/ folder; default is the user data folder
    (FRONTEND_SOURCES_DATA_DIR, else ~/.local/share/frontend-sources-mcp).`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { source: { type: 'string' }, kind: { type: 'string' }, repo: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
});
const command = positionals[0] ?? 'serve';

if (values.help || !['serve', 'update'].includes(command)) {
  console.log(USAGE);
} else if (command === 'serve') {
  serve();
} else {
  if (values.kind && !(KINDS as readonly string[]).includes(values.kind)) throw new Error(`unknown kind ${values.kind}`);
  let shown = 0;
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
