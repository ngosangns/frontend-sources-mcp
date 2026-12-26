// Tests for the one-update-per-folder lock with real child processes: a live holder refuses
// others, a dead holder's lock is taken over, crashed holders do not block, contenders never
// hold the lock at the same time, and corrupt lock files are treated as stale.
// Run with `npm run formal` (builds dist first; the children import dist/lock.js).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Busy, acquireLock, lockHolder } from '../src/lock.js';

const CHILD = join(dirname(fileURLToPath(import.meta.url)), 'lock-child.mjs');
const made: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'fsm-lock-'));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Line { ok?: boolean; pid?: number; overlap?: boolean; released?: boolean; busy?: boolean; holder?: number; message?: string }

function startChild(dir: string, holdMs: number, markerDir = ''): { child: ChildProcess; lines: Line[]; first: Promise<Line> } {
  const child = spawn(process.execPath, [CHILD, dir, String(holdMs), markerDir], { stdio: ['ignore', 'pipe', 'pipe'] });
  const lines: Line[] = [];
  let buffer = '';
  let wake: ((line: Line) => void) | null = null;
  const first = new Promise<Line>((resolve, reject) => {
    wake = resolve;
    child.on('error', reject);
    child.on('exit', (code) => {
      if (!lines.length) reject(new Error(`lock child exited ${code} without a line`));
    });
  });
  child.stdout!.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = JSON.parse(buffer.slice(0, at)) as Line;
      buffer = buffer.slice(at + 1);
      lines.push(line);
      wake?.(line);
      wake = null;
    }
  });
  return { child, lines, first };
}

const exited = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.on('exit', () => resolve());
  });

describe('update lock with real processes', () => {
  it('refuses a second actor while a live holder has it, and works after release', async () => {
    const dir = tempDir();
    const { child, first } = startChild(dir, 500);
    const held = await first;
    expect(held.ok).toBe(true);
    expect(held.pid).toBe(child.pid);
    expect(lockHolder(dir)).toBe(child.pid);
    expect(readFileSync(join(dir, 'update.lock'), 'utf8')).toBe(String(child.pid));
    expect(() => acquireLock(dir)).toThrow(Busy);
    try {
      acquireLock(dir);
    } catch (e) {
      expect(e).toBeInstanceOf(Busy);
      expect((e as Busy).pid).toBe(child.pid);
    }
    await exited(child);
    expect(existsSync(join(dir, 'update.lock'))).toBe(false);
    const release = acquireLock(dir);
    expect(existsSync(join(dir, 'update.lock'))).toBe(true);
    release();
    expect(existsSync(join(dir, 'update.lock'))).toBe(false);
  });

  it('takes over the lock of a process that was killed while holding it', async () => {
    const dir = tempDir();
    const { child, first } = startChild(dir, 5000);
    await first;
    child.kill('SIGKILL');
    await exited(child);
    expect(existsSync(join(dir, 'update.lock'))).toBe(true);
    const deadPid = Number(readFileSync(join(dir, 'update.lock'), 'utf8'));
    expect(deadPid).toBe(child.pid);
    expect(lockHolder(dir)).toBeUndefined();
    const release = acquireLock(dir);
    expect(Number(readFileSync(join(dir, 'update.lock'), 'utf8'))).toBe(process.pid);
    release();
    expect(existsSync(join(dir, 'update.lock'))).toBe(false);
    // A failed child (busy) leaves the holder's lock alone.
    expect(lockHolder(dir)).toBeUndefined();
  });

  it('takes over a lock left by a process that already exited', () => {
    const dir = tempDir();
    const gone = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    expect(gone.status).toBe(0);
    expect(gone.pid).toBeGreaterThan(0);
    writeFileSync(join(dir, 'update.lock'), String(gone.pid));
    const release = acquireLock(dir);
    expect(Number(readFileSync(join(dir, 'update.lock'), 'utf8'))).toBe(process.pid);
    release();
  });

  it('several contenders never hold the lock at the same time', async () => {
    const dir = tempDir();
    const markers = tempDir();
    for (let round = 0; round < 4; round++) {
      const kids = Array.from({ length: 5 }, () => startChild(dir, 120, markers));
      const results = await Promise.all(kids.map((k) => k.first));
      await Promise.all(kids.map((k) => exited(k.child)));
      const winners = results.filter((r) => r.ok);
      expect(winners.length).toBeGreaterThanOrEqual(1);
      for (const r of results) {
        if (r.ok) expect(r.overlap, `overlap in round ${round}`).toBe(false);
        else {
          expect(r.busy).toBe(true);
          expect(r.holder).toBeGreaterThan(0);
        }
      }
      expect(existsSync(join(dir, 'update.lock'))).toBe(false);
      expect(existsSync(join(markers, 'in-use'))).toBe(false);
    }
  }, 20_000);

  it('treats corrupt lock files (negative pid, zero, text, empty) as stale, never as a live holder', () => {
    for (const content of ['-1', '0', 'abc', '', '1e3', ' ', '99999999999999999999']) {
      const dir = tempDir();
      writeFileSync(join(dir, 'update.lock'), content);
      expect(lockHolder(dir), JSON.stringify(content)).toBeUndefined();
      const release = acquireLock(dir);
      expect(Number(readFileSync(join(dir, 'update.lock'), 'utf8'))).toBe(process.pid);
      release();
      expect(existsSync(join(dir, 'update.lock'))).toBe(false);
    }
  });

  it('lockHolder finds a live pid and ignores a dead one', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'update.lock'), String(process.pid));
    expect(lockHolder(dir)).toBe(process.pid);
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    writeFileSync(join(dir, 'update.lock'), String(dead.pid));
    expect(lockHolder(dir)).toBeUndefined();
    expect(lockHolder(tempDir())).toBeUndefined();
  });
});
