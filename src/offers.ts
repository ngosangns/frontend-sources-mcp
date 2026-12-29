import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from './adapters/context.js';
import { lookupRepos, repoOf } from './adapters/github.js';
import { FetchError } from './net/http.js';
import { safeLink } from './net/url.js';
import { ROOT } from './store.js';
import { fold } from './text.js';
import { OFFER_TYPES, type CatalogRecord, type Offer, type Source } from './types.js';
import { sortUses } from './uses.js';

/**
 * What a provider has besides its items: docs written for language models, an MCP server, agent skills, a CLI, a
 * Figma kit, tokens... Only links and facts are kept, never their text: all of it is written by third parties.
 *
 * Docs feeds (llms.txt) are looked for here and remembered in docs.json next to the data. Everything else is
 * written by hand, after a check, in offers.json at the root of the package. Nothing here connects to an MCP
 * server, runs a CLI or downloads a skill.
 */
export interface DocsEntry {
  /** Day of the last answer that settled something. */
  checked?: string;
  url?: string;
  bytes?: number;
  /** The file of a whole site that has more than this provider. */
  wide?: true;
  /** Checks in a row that failed since. */
  fails?: number;
}
export type DocsCache = Record<string, DocsEntry>;

export function readDocs(dir: string): DocsCache {
  try {
    return JSON.parse(readFileSync(join(dir, 'docs.json'), 'utf8')) as DocsCache;
  } catch {
    return {};
  }
}

/** One entry per line, sorted, so that an update shows as a small diff. */
export function writeDocs(dir: string, cache: DocsCache) {
  const path = join(dir, 'docs.json');
  const lines = Object.keys(cache).sort().map((id) => `${JSON.stringify(id)}:${JSON.stringify(cache[id])}`);
  writeFileSync(`${path}.${process.pid}.tmp`, `{\n${lines.join(',\n')}\n}\n`);
  renameSync(`${path}.${process.pid}.tmp`, path);
}

/** Of two caches, what was checked last. */
export function mergeDocs(a: DocsCache, b: DocsCache): DocsCache {
  const out = { ...a };
  for (const [id, entry] of Object.entries(b)) if (!out[id] || (entry.checked ?? '') >= (out[id]!.checked ?? '')) out[id] = entry;
  return out;
}

/** Hand-written offers by source id or registry name. */
export function loadOffers(path = join(ROOT, 'offers.json')): Record<string, Offer[]> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, Offer[]>;
}

/** A provider's own record: of a source, or of a registry in the directory. */
export const isProvider = (r: CatalogRecord) => r.id === r.source || (r.kind === 'registry' && r.attributes?.registry === r.id);

/** Sites whose root belongs to somebody else than the projects on them. */
const SHARED_SITE = /^(?:www\.)?(?:github\.com|gitlab\.com|codeberg\.org|npmjs\.com|huggingface\.co|figma\.com|jsr\.io|notion\.site)$/i;
/** Here every user has a host, and the projects of a user are its folders. */
const USER_SITE = /\.(?:github|gitlab)\.io$/i;

/** Where a provider's llms.txt can be: beside its page, then at the root of its site. */
export function docsUrls(home: string): { url: string; wide: boolean }[] {
  const url = new URL(home);
  if (SHARED_SITE.test(url.hostname)) return [];
  const folder = url.pathname.replace(/\/[^/]*\.[a-z]+$/i, '').replace(/\/+$/, '');
  const root = { url: `${url.origin}/llms.txt`, wide: folder !== '' };
  if (!folder) return [root];
  return [{ url: `${url.origin}${folder}/llms.txt`, wide: false }, ...(USER_SITE.test(url.hostname) ? [] : [root])];
}

const plain = (s: string) => fold(s).replace(/[^a-z0-9]+/g, '');

/**
 * Whether a text is a docs feed about this provider, and not an error page or the file of another product. The file
 * of a whole site must say more than the name of that site: a person or an agency with a registry on the side has
 * the same name in it, and not a word about the registry.
 */
export function isDocsOf(res: { url: string; body: string; contentType: string }, name: string, home: string, wide = false): boolean {
  if (/html/i.test(res.contentType) || /^\s*</.test(res.body) || res.body.trim().length < 100) return false;
  const host = (url: string) => new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  if (SHARED_SITE.test(host(res.url))) return false;
  const body = res.body.toLowerCase();
  const path = new URL(home).pathname.replace(/\/+$/, '').toLowerCase();
  const short = plain(name);
  const named = short.length > 2 && plain(res.body).includes(short);
  if (!wide) return body.includes(host(home) + path) || named;
  if (named && !plain(host(home)).includes(short)) return true;
  // The part of the site it lives in, as a full or a relative link.
  const part = `/${path.split('/')[1]}`;
  return [host(home), host(res.url), ']('].some((before) => {
    for (let at = body.indexOf(before + part); at >= 0; at = body.indexOf(before + part, at + 1)) if (!/[a-z0-9_]/.test(body[at + before.length + part.length] ?? '')) return true;
    return false;
  });
}

const DAY = 86_400_000;
/** Every provider is asked again within 30 days; the days differ, so that they do not all fall due together. */
const maxAge = (id: string) => 24 + ([...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 7);
export const due = (id: string, entry: DocsEntry | undefined, now: number) => !entry?.checked || now - Date.parse(entry.checked) >= maxAge(id) * DAY;

/** The site is gone or says there is no such file, as opposed to a refusal or a passing failure. */
const absent = (e: unknown) => e instanceof FetchError && (e.kind === 'notfound' || e.kind === 'robots' || (e.kind === 'http' && !(e.status && e.status >= 500)));

export interface DocsOptions { deadline: number; onProgress?: (done: number, total: number) => void; save?: () => void; concurrency?: number }

/** Looks for the docs feed of the providers that are due. Of what it reads only the address and the size are kept. */
export async function lookUpDocs(ctx: Context, records: CatalogRecord[], cache: DocsCache, options: DocsOptions) {
  const now = Date.parse(ctx.now);
  const todo = records.filter((r) => isProvider(r) && r.links.page && due(r.id, cache[r.id], now));
  // A provider whose page is a repository may name a site there.
  const repoOfPage = (r: CatalogRecord) => (SHARED_SITE.test(new URL(r.links.page!).hostname) ? repoOf(r.links.page) : undefined);
  const repos = [...new Set(todo.map(repoOfPage).filter((x): x is string => Boolean(x)))];
  const infos = repos.length ? await lookupRepos(ctx, repos) : new Map();
  let done = 0, saved = Date.now();
  const queue = [...todo];
  const check = async (r: CatalogRecord) => {
    const old = cache[r.id];
    const day = ctx.now.slice(0, 10);
    const repo = repoOfPage(r);
    const info = repo ? infos.get(repo) : undefined;
    let passing = info instanceof Error && !absent(info);
    const home = repo ? (info && !(info instanceof Error) ? (info.homepage as string | undefined) : undefined) : r.links.page!;
    for (const place of home ? docsUrls(home) : []) {
      try {
        const res = await ctx.fetch(place.url, { maxBytes: 6_000_000, timeoutMs: 15_000 });
        const url = safeLink(res.url);
        if (!url || !isDocsOf(res, r.name, home!, place.wide)) continue;
        cache[r.id] = { checked: day, url, bytes: Buffer.byteLength(res.body), ...(place.wide ? { wide: true as const } : {}) };
        return;
      } catch (e) {
        if (!absent(e)) passing = true;
      }
    }
    // Nothing known and nothing there: that settles it.
    if (!passing && !old?.url) return void (cache[r.id] = { checked: day });
    const fails = (old?.fails ?? 0) + 1;
    if (fails < 3) cache[r.id] = { ...old, fails };
    // Three times in a row: a missing file is dropped, a site that cannot be reached keeps what it had.
    else cache[r.id] = passing && old?.url ? { ...old, checked: day, fails: undefined } : { checked: day };
  };
  // Many of these sites share one host (Vercel), which stops answering for a while when asked 64 at a time.
  await Promise.all(Array.from({ length: options.concurrency ?? 16 }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      if (Date.now() > options.deadline) return;
      await check(r);
      done++;
      options.onProgress?.(done, todo.length);
      if (Date.now() - saved > 15_000) {
        saved = Date.now();
        options.save?.();
      }
    }
  }));
  options.save?.();
  return { due: todo.length, checked: done, found: todo.filter((r) => cache[r.id]?.url).length };
}

export const MAX_OFFERS = 8;
const RANK = { open: 0, login: 1, paid: 2 };
const TYPE_RANK = new Map<string, number>(OFFER_TYPES.map((t, n) => [t, n]));

/** What can be used freely first, then by type; at most MAX_OFFERS. */
export const sortOffers = (offers: Offer[]) =>
  [...offers].sort((a, b) => RANK[a.access] - RANK[b.access] || TYPE_RANK.get(a.type)! - TYPE_RANK.get(b.type)!).slice(0, MAX_OFFERS);

/** Puts on the providers' records what they offer, and on the sources what they are for. */
export function applyOffers(records: CatalogRecord[], docs: DocsCache, byHand: Record<string, Offer[]>, sources: Source[]): CatalogRecord[] {
  const uses = new Map(sources.map((s) => [s.id, s.does]));
  return records.map((r) => {
    if (!isProvider(r)) return r;
    const { offers: _, does: __, ...rest } = r;
    const hand = (byHand[r.id] ?? []).map((o) => ({ ...o, via: 'hand' as const }));
    const found = docs[r.id];
    const feed: Offer[] = found?.url && !hand.some((o) => o.type === 'docs')
      ? [{ type: 'docs', url: found.url, access: 'open', bytes: found.bytes, note: found.wide ? 'covers the whole site' : undefined, checked: found.checked, via: 'probe' }]
      : [];
    const offers = sortOffers([...feed, ...hand]);
    const does = r.id === r.source ? sortUses(uses.get(r.id) ?? []) : [];
    return { ...rest, ...(does.length ? { does } : {}), ...(offers.length ? { offers } : {}) };
  });
}
