import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class Busy extends Error {
  constructor(readonly pid: number) {
    super(`another update is running (process ${pid})`);
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

export function lockHolder(dir: string): number | undefined {
  try {
    const raw = readFileSync(join(dir, 'update.lock'), 'utf8').trim();
    // Only a plain positive pid (as written by acquireLock) can name a live holder; "-1" would
    // otherwise signal every process and block the update for ever.
    if (!/^[1-9]\d{0,9}$/.test(raw)) return undefined;
    const pid = Number(raw);
    return pid <= 0x7fffffff && alive(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
}

/** One update per data folder. A lock left by a killed process is taken over. Returns the release function. */
export function acquireLock(dir: string): () => void {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'update.lock');
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFileSync(path, String(process.pid), { flag: 'wx' });
      return () => rmSync(path, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const holder = lockHolder(dir);
    if (holder) throw new Busy(holder);
    try {
      // Renaming first means only one of two processes removes the dead lock.
      renameSync(path, `${path}.${process.pid}`);
      rmSync(`${path}.${process.pid}`, { force: true });
    } catch {
      // Someone else removed it.
    }
  }
  throw new Busy(0);
}
