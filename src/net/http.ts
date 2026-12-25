import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { join } from 'node:path';
import { brotliDecompressSync, createBrotliDecompress, createGunzip, createInflate, gunzipSync, gzipSync, inflateSync } from 'node:zlib';
import robotsParser from 'robots-parser';
import { isPrivateAddress, publicUrl } from './url.js';

export const USER_AGENT = 'frontend-sources-mcp/0.1';

export type FailureKind = 'blocked' | 'robots' | 'notfound' | 'network' | 'timeout' | 'too-large' | 'unsafe' | 'http' | 'budget';

export class FetchError extends Error {
  constructor(readonly kind: FailureKind, message: string, readonly status?: number) {
    super(message);
  }
  /** The site said no (as opposed to the page not being there or a passing failure). */
  get refused() {
    return this.kind === 'blocked' || this.kind === 'robots';
  }
}

export interface Response { url: string; status: number; body: string; contentType: string; notModified?: boolean }
export interface RequestOptions { headers?: Record<string, string>; method?: 'GET' | 'POST' | 'HEAD'; body?: string; maxBytes?: number; robots?: boolean; timeoutMs?: number; /** Stop reading once the text so far matches (e.g. the end of <head>). */ until?: RegExp }
export type Fetcher = (url: string, options?: RequestOptions) => Promise<Response>;

export interface HttpOptions {
  cacheDir?: string;
  maxRequests?: number;
  perHost?: number;
  pauseMs?: number;
  timeoutMs?: number;
  /** Only for tests against a local server: skips the private-address guard. */
  allowPrivate?: boolean;
}

const lookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 4);
    const list = addresses as { address: string; family: number }[];
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) return callback(new FetchError('unsafe', `${hostname} resolves to a private address`), '', 4);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Host { active: number; queue: (() => void)[]; next: number; refusals: number }

/** Polite HTTP client: robots.txt, per-host limits, request budget, conditional requests, no private addresses. */
export function createFetcher(options: HttpOptions = {}): Fetcher & { requests: () => number } {
  const { cacheDir, maxRequests = 12000, perHost = 2, pauseMs = 250, timeoutMs = 30_000, allowPrivate = false } = options;
  const parse = (value: string, base?: string) => (allowPrivate ? new URL(value, base) : publicUrl(value, base));
  const hosts = new Map<string, Host>();
  const robots = new Map<string, Promise<(url: string) => boolean>>();
  let requests = 0;
  if (cacheDir) mkdirSync(cacheDir, { recursive: true });

  async function withHost<T>(name: string, run: (host: Host) => Promise<T>): Promise<T> {
    let host = hosts.get(name);
    if (!host) hosts.set(name, (host = { active: 0, queue: [], next: 0, refusals: 0 }));
    while (host.active >= perHost) await new Promise<void>((r) => host.queue.push(r));
    host.active++;
    try {
      const wait = host.next - Date.now();
      host.next = Math.max(Date.now(), host.next) + pauseMs;
      if (wait > 0) await sleep(wait);
      return await run(host);
    } finally {
      host.active--;
      host.queue.shift()?.();
    }
  }

  function send(url: URL, o: RequestOptions, headers: Record<string, string>): Promise<{ res: IncomingMessage; body: Buffer }> {
    if (++requests > maxRequests) throw new FetchError('budget', `request limit of ${maxRequests} reached`);
    const max = o.maxBytes ?? 30_000_000;
    const limit = o.timeoutMs ?? timeoutMs;
    return new Promise((resolve, reject) => {
      const fail = (e: unknown) => reject(e instanceof FetchError ? e : new FetchError('network', (e as Error).message));
      const req = (url.protocol === 'https:' ? https : http).request(url, { method: o.method ?? 'GET', headers, ...(allowPrivate ? {} : { lookup }) }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        if (o.until && res.statusCode === 200) {
          const enc = res.headers['content-encoding'];
          const stream = enc === 'gzip' ? res.pipe(createGunzip()) : enc === 'br' ? res.pipe(createBrotliDecompress()) : enc === 'deflate' ? res.pipe(createInflate()) : res;
          let text = '';
          const done = () => {
            resolve({ res, body: Buffer.from(text) });
            req.destroy();
          };
          stream.setEncoding('utf8');
          stream.on('data', (c: string) => {
            text += c;
            if (o.until!.test(text) || text.length > max) done();
          });
          stream.on('end', done);
          stream.on('error', fail);
          res.on('error', fail);
          return;
        }
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > max) req.destroy(new FetchError('too-large', `response over ${max} bytes`));
          else chunks.push(c);
        });
        res.on('error', fail);
        res.on('end', () => {
          try {
            let body: Buffer = Buffer.concat(chunks);
            const enc = res.headers['content-encoding'];
            const z = { maxOutputLength: max };
            if (body.length && enc === 'gzip') body = gunzipSync(body, z);
            else if (body.length && enc === 'br') body = brotliDecompressSync(body, z);
            else if (body.length && enc === 'deflate') body = inflateSync(body, z);
            resolve({ res, body });
          } catch (e) {
            fail(e);
          }
        });
      });
      const timer = setTimeout(() => req.destroy(new FetchError('timeout', `no full response within ${limit} ms`)), limit);
      req.on('close', () => clearTimeout(timer));
      req.on('error', fail);
      req.end(o.body);
    });
  }

  const cachePath = (url: string) => join(cacheDir!, createHash('sha1').update(url).digest('hex') + '.gz');
  function readCache(url: string): { etag?: string; lastModified?: string; contentType: string; finalUrl: string; body: string } | undefined {
    if (!cacheDir) return;
    try {
      return JSON.parse(gunzipSync(readFileSync(cachePath(url))).toString());
    } catch {
      return;
    }
  }

  async function request(input: string, o: RequestOptions, checkRobots: boolean): Promise<Response> {
    const method = o.method ?? 'GET';
    const cached = method === 'GET' && !o.until ? readCache(input) : undefined;
    let url: URL;
    try {
      url = parse(input);
    } catch (e) {
      throw new FetchError('unsafe', (e as Error).message);
    }
    const origin = url.origin;
    for (let redirects = 0, retries = 0; ; ) {
      if (checkRobots && !(await allowed(url))) throw new FetchError('robots', `robots.txt of ${url.host} disallows this path`);
      const headers: Record<string, string> = { 'user-agent': USER_AGENT, 'accept-encoding': 'gzip, br, deflate', accept: '*/*' };
      // Credentials never follow a redirect to another origin.
      for (const [k, v] of Object.entries(o.headers ?? {})) if (url.origin === origin || k.toLowerCase() !== 'authorization') headers[k.toLowerCase()] = v;
      if (cached?.etag) headers['if-none-match'] = cached.etag;
      else if (cached?.lastModified) headers['if-modified-since'] = cached.lastModified;
      if (o.body) headers['content-length'] = String(Buffer.byteLength(o.body));

      const { res, body } = await withHost(url.host, async (host) => {
        if (host.refusals >= 3) throw new FetchError('blocked', `${url.host} keeps answering 429`, 429);
        const out = await send(url, o, headers);
        if (out.res.statusCode === 429) {
          host.refusals++;
          host.next = Date.now() + Math.min(Number(out.res.headers['retry-after']) * 1000 || 5000 * host.refusals, 30_000);
        }
        return out;
      });
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (status >= 300 && status < 400 && status !== 304 && location) {
        if (++redirects > 5) throw new FetchError('http', 'too many redirects', status);
        try {
          url = parse(location, url.href);
        } catch (e) {
          throw new FetchError('unsafe', `redirect: ${(e as Error).message}`);
        }
        continue;
      }
      if (status === 304 && cached) return { url: cached.finalUrl, status: 200, body: cached.body, contentType: cached.contentType, notModified: true };
      if (status === 429) {
        const wait = Number(res.headers['retry-after']) || 0;
        if (retries++ < 2 && wait <= 30) continue;
        throw new FetchError('blocked', `HTTP 429 from ${url.host}`, status);
      }
      const text = body.toString('utf8');
      const challenge = res.headers['cf-mitigated'] === 'challenge' || ((status === 503 || status === 200) && /<title>\s*(Just a moment|Attention Required|Vercel Security Checkpoint)/i.test(text));
      if (status === 401 || status === 402 || status === 403 || challenge) throw new FetchError('blocked', challenge ? `bot check at ${url.host}` : `HTTP ${status} from ${url.host}`, status);
      if (status === 404 || status === 410) throw new FetchError('notfound', `HTTP ${status}`, status);
      if (status >= 500 && retries++ < 1) {
        await sleep(1000);
        continue;
      }
      if (status < 200 || status >= 300) throw new FetchError('http', `HTTP ${status} from ${url.host}`, status);
      const contentType = String(res.headers['content-type'] ?? '');
      if (cacheDir && method === 'GET' && !o.until && (res.headers.etag || res.headers['last-modified'])) {
        const entry = { etag: res.headers.etag, lastModified: res.headers['last-modified'], contentType, finalUrl: url.href, body: text };
        const path = cachePath(input);
        writeFileSync(path + '.tmp', gzipSync(JSON.stringify(entry)));
        renameSync(path + '.tmp', path);
      }
      return { url: url.href, status, body: text, contentType };
    }
  }

  async function allowed(url: URL): Promise<boolean> {
    let rules = robots.get(url.origin);
    if (!rules) {
      rules = request(`${url.origin}/robots.txt`, { maxBytes: 1_000_000, timeoutMs: 15_000 }, false).then(
        (r) => {
          const parsed = (robotsParser as unknown as (u: string, c: string) => { isAllowed(u: string, ua: string): boolean | undefined })(`${url.origin}/robots.txt`, r.contentType.includes('html') ? '' : r.body);
          return (u: string) => parsed.isAllowed(u, USER_AGENT) !== false;
        },
        (e: FetchError) => {
          // RFC 9309: no robots.txt (4xx) allows all; a server error means stay away.
          const deny = e.status !== undefined && e.status >= 500;
          return () => !deny;
        },
      );
      robots.set(url.origin, rules);
    }
    return (await rules)(url.href);
  }

  return Object.assign((url: string, o: RequestOptions = {}) => request(url, o, o.robots !== false), { requests: () => requests });
}
