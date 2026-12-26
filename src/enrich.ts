import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { links, parseSitemap } from './adapters/componentList.js';
import { parsePage } from './adapters/page.js';
import { FetchError, type Fetcher } from './net/http.js';
import { safeLink } from './net/url.js';
import { slug } from './text.js';
import type { CatalogRecord } from './types.js';

/**
 * Human pages and images of items. Feeds rarely state them, so they are looked up once and remembered in
 * pages.json next to the data: an update only asks about items and pages it has not seen. "" = asked, none.
 */
export interface PageCache {
  /** registry item id -> its human page. */
  pages: Record<string, string>;
  /** page URL -> og:image of that page. */
  images: Record<string, string>;
  /** registry name -> image of the registry's homepage. */
  homes: Record<string, string>;
}

const emptyCache = (): PageCache => ({ pages: {}, images: {}, homes: {} });

export function readCache(dir: string): PageCache {
  try {
    return { ...emptyCache(), ...JSON.parse(readFileSync(join(dir, 'pages.json'), 'utf8')) };
  } catch {
    return emptyCache();
  }
}

/** One entry per line, sorted, so that an update shows as a small diff. */
export function writeCache(dir: string, cache: PageCache) {
  const part = (o: Record<string, string>) => Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${JSON.stringify(o[k])}`).join(',\n');
  const path = join(dir, 'pages.json');
  writeFileSync(`${path}.${process.pid}.tmp`, `{"pages":{\n${part(cache.pages)}\n},"images":{\n${part(cache.images)}\n},"homes":{\n${part(cache.homes)}\n}}\n`);
  renameSync(`${path}.${process.pid}.tmp`, path);
}

export const mergeCaches = (a: PageCache, b: PageCache): PageCache => ({
  pages: { ...a.pages, ...b.pages }, images: { ...a.images, ...b.images }, homes: { ...a.homes, ...b.homes },
});

const CATALOG_DIR = /(components?|blocks?|docs|ui|hooks?|templates?|items?|animations?|elements?|primitives?|library|patterns|charts|effects|backgrounds|loaders|icons?|themes?|previews?|maps|sounds?|sections?)(\/|$)/i;
const LOCALE = /^\/(de|es|fr|it|ja|ko|pt|pt-br|ru|zh|zh-cn|tr|vi|ar|hi|id|nl|pl)(\/|$)/i;

/**
 * Which of a site's links are the pages of these items. A directory counts as the items' home only if it
 * holds several of them, or one and is named like a catalog, so that /blog is not the page of an item "blog".
 */
/** Two-label public suffixes where the registrable site has three labels (example.co.uk). */
const MULTI_SUFFIX = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'com.au', 'net.au', 'org.au',
  'edu.au', 'gov.au', 'co.nz', 'net.nz', 'org.nz', 'com.br', 'net.br', 'org.br', 'com.cn', 'net.cn', 'org.cn',
  'com.sg', 'com.my', 'com.hk', 'com.tw', 'co.kr', 'co.in', 'net.in', 'org.in', 'co.id', 'co.th', 'com.vn',
  'com.ph', 'com.pk', 'com.bd', 'com.ng', 'com.eg', 'com.sa', 'com.ae', 'com.tr', 'com.mx', 'com.ar', 'com.co',
  'com.pe', 'com.ua', 'com.pl', 'co.il', 'co.za',
]);
/** Shared hosting/tenant domains: only the very same host belongs to the site. */
const SHARED_ROOT = /^(?:vercel\.app|netlify\.app|github\.io|pages\.dev|workers\.dev|blogspot\.com|wordpress\.com|wixsite\.com|webflow\.io|tumblr\.com|appspot\.com|herokuapp\.com|gitlab\.io|bitbucket\.io|azurewebsites\.net|firebaseapp\.com|sourceforge\.io)$/i;

const registrableRoot = (site: string): string => {
  const labels = site.split('.');
  if (labels.length <= 2) return site;
  const last2 = labels.slice(-2).join('.');
  return MULTI_SUFFIX.has(last2) ? labels.slice(-3).join('.') : last2;
};

export function matchPages(names: string[], urls: string[], home: string): Map<string, string> {
  const wanted = new Map(names.map((n) => [slug(n), n]));
  const site = new URL(home).hostname.replace(/^www\./, '');
  const root = registrableRoot(site);
  const shared = SHARED_ROOT.test(root);
  const byDir = new Map<string, Map<string, string>>();
  for (const value of new Set(urls)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      continue;
    }
    // Subdomains of the same registrable domain count; other sites and shared hosts' neighbours do not.
    const host = url.hostname.replace(/^www\./, '');
    if (shared ? host !== site : !(host === site || host === root || host.endsWith(`.${root}`))) continue;
    if (url.hash || LOCALE.test(url.pathname)) continue;
    const path = url.pathname.replace(/\/$/, '');
    const cut = path.lastIndexOf('/');
    const name = wanted.get(slug(path.slice(cut + 1).replace(/\.html?$/, '')));
    if (!name || !path.slice(cut + 1)) continue;
    const dir = url.origin + path.slice(0, cut);
    let found = byDir.get(dir);
    if (!found) byDir.set(dir, (found = new Map()));
    if (!found.has(name)) found.set(name, url.origin + url.pathname);
  }
  const out = new Map<string, string>();
  const rank = ([dir, found]: [string, Map<string, string>]) => found.size + (CATALOG_DIR.test(new URL(dir || home).pathname) ? 1e6 : 0);
  for (const [dir, found] of [...byDir].sort((a, b) => rank(b) - rank(a))) {
    const catalog = CATALOG_DIR.test(new URL(dir).pathname);
    if (!(catalog || found.size >= 3)) continue;
    for (const [name, url] of found) if (!out.has(name)) out.set(name, url);
  }
  return out;
}

const HEAD = /<\/head\s*>|<body[\s>]/i;

export interface EnrichOptions {
  fetch: Fetcher;
  /** Stop asking after this time (ms since epoch); what is left is asked next time. */
  deadline: number;
  onProgress?: (done: number, total: number) => void;
  save?: () => void;
}

/** A refusal or a limit: ask again another day instead of remembering "none". */
const passing = (e: unknown) => !(e instanceof FetchError) || !['notfound', 'http', 'robots'].includes(e.kind);

/** A signed address expires, and reads as a leaked token once committed. */
const lasting = (image = '') => (/[?&]token=/i.test(image) ? '' : image);

async function read(fetch: Fetcher, url: string) {
  return fetch(url, { maxBytes: 3_000_000, until: HEAD, timeoutMs: 15_000 });
}

/** Sitemap(s) and homepage links of a site. */
async function siteLinks(fetch: Fetcher, home: string, cache: PageCache, registry: string): Promise<string[]> {
  const urls: string[] = [];
  const origin = new URL(home).origin;
  try {
    const res = await fetch(home, { maxBytes: 8_000_000 });
    urls.push(...links(res.body, res.url).map((l) => l.url));
    cache.homes[registry] = lasting(parsePage(res.body, res.url).image);
  } catch (e) {
    if (!passing(e)) cache.homes[registry] = '';
  }
  for (const map of new Set([`${origin}/sitemap.xml`, new URL('sitemap.xml', home.replace(/\/?$/, '/')).href])) {
    try {
      const res = await fetch(map, { maxBytes: 20_000_000 });
      if (!res.body.includes('<loc>')) continue;
      if (/<sitemapindex/.test(res.body)) {
        for (const child of parseSitemap(res.body).slice(0, 8)) if (safeLink(child)) urls.push(...parseSitemap((await fetch(child, { maxBytes: 20_000_000 })).body));
      } else urls.push(...parseSitemap(res.body));
      break;
    } catch {
      // The homepage links are what there is.
    }
  }
  return urls;
}

/** Looks up what the cache does not know yet about these records, filling the cache. */
export async function lookUp(records: CatalogRecord[], all: CatalogRecord[], cache: PageCache, options: EnrichOptions): Promise<void> {
  const { fetch, deadline } = options;
  const registries = new Map(all.filter((r) => r.kind === 'registry' && r.attributes?.registry).map((r) => [String(r.attributes!.registry), r.links.page]));
  const groups = new Map<string, CatalogRecord[]>();
  const lists = new Map<string, CatalogRecord[]>();
  for (const r of records) {
    if (r.provenance.adapter === 'shadcn-registry' || (r.kind === 'registry' && r.attributes?.registry)) {
      const ns = String(r.attributes?.registry ?? r.source);
      (groups.get(ns) ?? groups.set(ns, []).get(ns)!).push(r);
    } else if (r.provenance.adapter === 'component-list' && !r.images && r.links.docs && !r.links.docs.startsWith('https://github.com/')) {
      (lists.get(r.source) ?? lists.set(r.source, []).get(r.source)!).push(r);
    }
  }
  let total = 0, done = 0, saved = Date.now();
  const tick = () => {
    options.onProgress?.(done, total);
    if (Date.now() - saved > 15_000) {
      saved = Date.now();
      options.save?.();
    }
  };

  /**
   * og:image of each page, two at a time; gives up on a site whose first pages have no picture of their own.
   * Returns the pages that do not exist: a sitemap may list pages that the site does not serve.
   */
  const pictures = async (pages: string[]) => {
    const dead = new Set<string>();
    const queue = [...new Set(pages)].filter((p) => cache.images[p] === undefined);
    total += queue.length;
    const seen = new Map<string, number>();
    let asked = 0, refused = 0;
    const lane = async () => {
      for (let page = queue.shift(); page; page = queue.shift()) {
        if (Date.now() > deadline || refused >= 4) return;
        try {
          const image = lasting(parsePage((await read(fetch, page)).body, page).image);
          cache.images[page] = image;
          if (image) seen.set(image, (seen.get(image) ?? 0) + 1);
          refused = 0;
          // Same picture (or none) on the first dozen pages: the site has none per item.
          if (++asked === 12 && ![...seen.values()].some((n) => n < 3)) {
            for (const rest of queue.splice(0)) cache.images[rest] = '';
          }
        } catch (e) {
          if (passing(e)) refused++;
          else cache.images[page] = '';
          if (e instanceof FetchError && e.kind === 'notfound') {
            dead.add(page);
            // A dozen pages and not one of them there: none of this site's links can be trusted.
            if (!asked && dead.size === 12) for (const rest of queue.splice(0)) {
              cache.images[rest] = '';
              dead.add(rest);
            }
          }
        }
        done++;
        tick();
      }
    };
    await Promise.all([lane(), lane()]);
    return dead;
  };

  const tasks: (() => Promise<void>)[] = [];
  for (const [ns, items] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    tasks.push(async () => {
      // A catalog source with its own registry has its page as homepage.
      const home = registries.get(ns) ?? all.find((r) => r.id === ns && r.id === r.source)?.links.page;
      if (!home || home.startsWith('https://github.com/')) return;
      const members = items.filter((r) => r.kind !== 'registry');
      const unseen = members.filter((r) => cache.pages[r.id] === undefined);
      if ((unseen.length || cache.homes[ns] === undefined) && Date.now() < deadline) {
        const urls = await siteLinks(fetch, home, cache, ns);
        const found = matchPages(members.map((r) => r.name), urls, home);
        // With no links at all the site may only be down: try again next time.
        if (urls.length) for (const r of unseen) cache.pages[r.id] = found.get(r.name) ?? '';
        tick();
      }
      const dead = await pictures(members.map((r) => cache.pages[r.id]!).filter(Boolean));
      for (const r of members) if (dead.has(cache.pages[r.id]!)) cache.pages[r.id] = '';
    });
  }
  for (const items of lists.values()) tasks.push(async () => void (await pictures(items.map((r) => r.links.docs!))));
  // The fetcher keeps each host to two requests; this bounds the sites worked on at once.
  await Promise.all(Array.from({ length: 64 }, async () => {
    for (let task = tasks.shift(); task; task = tasks.shift()) await task().catch(() => {});
  }));
  options.save?.();
}

/** Puts the cached page and image links on the records. A picture several pages share is the site's, not the item's. */
export function apply(records: CatalogRecord[], cache: PageCache): CatalogRecord[] {
  const uses = new Map<string, number>();
  for (const image of Object.values(cache.images)) if (image) uses.set(image, (uses.get(image) ?? 0) + 1);
  const siteImages = new Set(Object.values(cache.homes).filter(Boolean));
  return records.map((r) => {
    if (r.kind === 'registry') {
      const home = cache.homes[String(r.attributes?.registry)];
      return home && !r.images ? { ...r, images: [{ url: home, type: 'og' }] } : r;
    }
    if (r.id === r.source) return r;
    const page = r.provenance.adapter === 'shadcn-registry' ? cache.pages[r.id] : r.provenance.adapter === 'component-list' ? r.links.docs : undefined;
    if (!page) return r;
    const image = cache.images[page];
    const own = image && uses.get(image)! < 3 && !siteImages.has(image);
    const next = r.provenance.adapter === 'shadcn-registry' ? { ...r, links: { ...r.links, page } } : r;
    return own && !r.images ? { ...next, images: [{ url: image, type: 'og' }] } : next;
  });
}
