import { FetchError, type Fetcher, type RequestOptions } from '../net/http.js';
import type { CatalogRecord } from '../types.js';

export interface Context {
  fetch: Fetcher;
  now: string;
  githubToken?: string;
}

export type ItemRecord = Omit<CatalogRecord, 'status' | 'fetchedAt' | 'provenance'> & { provenanceUrl: string };

export async function getJson<T = unknown>(ctx: Context, url: string, options?: RequestOptions): Promise<T> {
  const res = await ctx.fetch(url, options);
  try {
    return JSON.parse(res.body) as T;
  } catch {
    throw new FetchError('http', `not JSON: ${url}`);
  }
}

/** Fetch shared by several jobs of one run (Google Fonts metadata, GitHub batches, ...). */
export function once<T>(load: (ctx: Context) => Promise<T>): (ctx: Context) => Promise<T> {
  const runs = new WeakMap<Context, Promise<T>>();
  return (ctx) => {
    let p = runs.get(ctx);
    if (!p) runs.set(ctx, (p = load(ctx)));
    return p;
  };
}
