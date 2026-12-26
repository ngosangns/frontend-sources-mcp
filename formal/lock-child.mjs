// Child process used by formal/lock.formal.test.ts. Tries to take the update lock in `dir`,
// reports on stdout, holds it for `holdMs`, then releases it. With `markerDir`, also checks
// mutual exclusion with an exclusive marker file while the lock is held.
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLock, Busy } from '../dist/lock.js';

const [dir, holdMs = '100', markerDir = ''] = process.argv.slice(2);
const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
try {
  const release = acquireLock(dir);
  let overlap = false;
  if (markerDir) {
    try {
      writeFileSync(join(markerDir, 'in-use'), String(process.pid), { flag: 'wx' });
    } catch (e) {
      if (e && e.code === 'EEXIST') overlap = true;
    }
  }
  say({ ok: true, pid: process.pid, overlap });
  await new Promise((resolve) => setTimeout(resolve, Number(holdMs)));
  if (markerDir) rmSync(join(markerDir, 'in-use'), { force: true });
  release();
  say({ released: true });
} catch (e) {
  say({ ok: false, busy: e instanceof Busy, holder: e instanceof Busy ? e.pid : undefined, message: e.message });
}
