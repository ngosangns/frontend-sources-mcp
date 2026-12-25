import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import type { Context } from '../src/adapters/context.js';
import { FetchError, type Fetcher } from '../src/net/http.js';

export const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
export const json = (name: string) => JSON.parse(fixture(name));

/** Answers from a table of URL -> body or error; everything else is a 404. Records what was asked. */
export function fakeFetch(table: Record<string, string | Error>): Fetcher & { asked: string[] } {
  const asked: string[] = [];
  const fetch: Fetcher = async (url) => {
    asked.push(url);
    const hit = table[url];
    if (hit === undefined) throw new FetchError('notfound', 'HTTP 404', 404);
    if (hit instanceof Error) throw hit;
    const contentType = hit.startsWith('<!doctype') ? 'text/html' : hit.startsWith('<?xml') ? 'application/xml' : 'text/plain';
    return { url, status: 200, body: hit, contentType };
  };
  return Object.assign(fetch, { asked });
}

export const context = (table: Record<string, string | Error>, extra: Partial<Context> = {}): Context => ({ fetch: fakeFetch(table), now: '2026-01-01T00:00:00.000Z', ...extra });

const made: string[] = [];
export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'fsm-test-'));
  made.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
