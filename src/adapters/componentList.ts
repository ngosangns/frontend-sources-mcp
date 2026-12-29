import { FetchError } from '../net/http.js';
import { safeLink } from '../net/url.js';
import { clean, compact, slug, titleCase } from '../text.js';
import type { Source } from '../types.js';
import { getJson, type Context, type ItemRecord } from './context.js';
import { repoOf } from './github.js';
import { fetchPackage } from './npm.js';

export interface Entry { url: string; title?: string; description?: string }

const SECTION = /\/(components?|vue-components|primitives|blocks)\/(?:(?:react|solid|vue|svelte|angular)\/)?((?:[a-z0-9-]+\/)?[a-z0-9-]+?)(?:\.mdx?|\.html|\.txt)?\/?$/i;
/** Docs exported for language models add a file name of their own: .../button/llms.txt, .../button/index.md. */
const LLMS_SUFFIX = /\/(llms|index)\.(txt|md)$/i;
/** Mantine names them /llms/<package>-<component>.md. */
const PACKAGE_PREFIXED = /\/llms\/(core|dates|charts)-([a-z0-9-]+)\.md$/i;
const NOT_COMPONENT = /^(index|overview|introduction|installation|getting-started|changelog|all|new|theming|styling|usage|releases?|categor(y|ies)|props|api)$|changelog|migration/i;

/** Links of a llms.txt: `- [Title](url): description`, or the description indented on the next line. */
export function parseLlms(text: string, base: string): Entry[] {
  const out: Entry[] = [];
  const lines = text.split(/\r?\n/);
  const link = /^[ \t]*[-*][ \t]*\[([^\]\n]{1,100})\]\(([^)\s]+)\)(?:[ \t]*\([^)\n]{1,40}\))?(?:[ \t]*[:–-][ \t]*(.*))?/;
  for (let i = 0; i < lines.length; i++) {
    const m = link.exec(lines[i]!);
    if (!m) continue;
    const url = safeLink(m[2], base);
    if (!url) continue;
    let description = clean(m[3]);
    if (!description) {
      const next = lines[i + 1] ?? '';
      if (/^[ \t]{2,}\S/.test(next) && !/^[ \t]*[-*][ \t]*\[/.test(next)) description = clean(next);
    }
    out.push(compact({ url, title: clean(m[1], 100), description }));
  }
  return out;
}

export const parseSitemap = (xml: string): string[] => [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));

/** Keeps the links that are pages of one component each, one per component. */
export function components(entries: Entry[], source: Source, indexUrl: string): ItemRecord[] {
  const byName = new Map<string, ItemRecord>();
  const base = new URL(source.url!);
  for (const e of entries) {
    const url = new URL(e.url);
    // The index of one site sometimes lists other sites; those are not its components.
    if (url.hostname.replace(/^www\./, '') !== new URL(indexUrl).hostname.replace(/^www\./, '') && url.hostname !== base.hostname) continue;
    const m = PACKAGE_PREFIXED.exec(url.pathname) ?? SECTION.exec(url.pathname.replace(LLMS_SUFFIX, ''));
    if (!m) continue;
    const name = slug(m[2]!.split('/').pop()!);
    if (!name || name.length > 60 || NOT_COMPONENT.test(name) || (source.skip && new RegExp(`^(${source.skip})$`).test(name))) continue;
    const old = byName.get(name);
    if (old) {
      old.description ??= e.description;
      continue;
    }
    byName.set(name, compact({
      id: `${source.id}/${name}`,
      name: e.title ?? titleCase(name),
      description: e.description,
      kind: (m[1]!.toLowerCase() === 'blocks' ? 'block' : 'component') as ItemRecord['kind'],
      source: source.id,
      frameworks: source.frameworks?.map((f) => ({ ...f, via: 'catalog' as const })),
      links: { docs: e.url },
      licence: source.licence,
      price: source.price === 'free' ? 'free' : undefined,
      provenanceUrl: indexUrl,
    }));
  }
  return [...byName.values()].slice(0, 1500);
}

const DOCS_FILE = /(?:^|\/)(?:docs?|documentation|website|site|www|content|apps\/(?:docs|www|web))\/(?:[^/]+\/){0,5}?(?:components?|vue-components|primitives)\/(?:([a-z0-9_-]+)\/(?:index|page|README|en-US)|([a-z0-9_-]+?)(?:\.en(?:-US)?)?)\.(?:md|mdx|markdown)$/i;
/** Translations and old versions of the same pages. */
const DOCS_SKIP = /(^|\/)(zh|zh-CN|zh-Hans|cn|ja|ko|ru|fr|es|pt-BR|versioned_docs|node_modules|changelog|blog)(\/|$)|\.zh[-_]?\w*\./i;

/** One record per component page in the documentation folder of the repository. */
export function fromRepoTree(paths: string[], source: Source, repo: string): ItemRecord[] {
  const byName = new Map<string, ItemRecord>();
  const tree = `https://github.com/${repo}`;
  for (const path of paths) {
    const m = DOCS_SKIP.test(path) ? null : DOCS_FILE.exec(path);
    if (!m) continue;
    const name = slug((m[1] ?? m[2]!).replace(/([a-z0-9])([A-Z])/g, '$1-$2'));
    if (!name || name.length > 60 || NOT_COMPONENT.test(name) || byName.has(name)) continue;
    byName.set(name, compact({
      id: `${source.id}/${name}`,
      name: titleCase(name),
      kind: 'component' as const,
      source: source.id,
      frameworks: source.frameworks?.map((f) => ({ ...f, via: 'catalog' as const })),
      links: { docs: `${tree}/blob/HEAD/${path.split('/').map(encodeURIComponent).join('/')}`, repo: tree },
      licence: source.licence,
      price: source.price === 'free' ? 'free' : undefined,
      provenanceUrl: `https://api.github.com/repos/${repo}/git/trees/HEAD`,
    }));
  }
  return [...byName.values()].slice(0, 1500);
}

const TREE = /^https:\/\/api\.github\.com\/repos\/([\w.-]+\/[\w.-]+)\/git\/trees\/HEAD\?recursive=1$/;

/** The files of a repository. */
async function repoFiles(ctx: Context, repo: string): Promise<string[]> {
  const headers: Record<string, string> = { accept: 'application/vnd.github+json' };
  if (ctx.githubToken) headers.authorization = `Bearer ${ctx.githubToken}`;
  const data = await getJson<{ tree?: { path: string; type: string }[] }>(ctx, `https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`, { headers, robots: false, maxBytes: 40_000_000 });
  return (data.tree ?? []).filter((e) => e.type === 'blob').map((e) => e.path);
}

async function repoDocs(ctx: Context, source: Source): Promise<ItemRecord[]> {
  let repo = source.repo;
  if (!repo && source.npm?.[0]) {
    try {
      repo = repoOf((await fetchPackage(ctx, source.npm[0])).repository);
    } catch {
      return [];
    }
  }
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return [];
  return fromRepoTree(await repoFiles(ctx, repo), source, repo);
}

/** Every link of a sitemap, an llms.txt or an HTML page, with what a video sitemap says about it. */
export function links(body: string, base: string): (Entry & { image?: string })[] {
  if (body.includes('<loc>')) {
    return body.split('<url>').flatMap((block) => {
      const url = safeLink(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/.exec(block)?.[1]?.replace(/&amp;/g, '&'));
      if (!url) return [];
      const tag = (name: string) => new RegExp(`<video:${name}>([^<]*)<`).exec(block)?.[1];
      return [compact({ url, title: clean(tag('title'), 100), description: clean(tag('description')), image: safeLink(tag('thumbnail_loc')) })];
    });
  }
  const html = [...body.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)].map((m) => safeLink((m[1] ?? m[2] ?? m[3])!.replace(/&amp;/g, '&'), base));
  return [...parseLlms(body, base), ...html.filter((u): u is string => Boolean(u)).map((url) => ({ url }))];
}

/** The list a source configures itself: the links of one page that match its pattern. */
export function matched(found: (Entry & { image?: string })[], source: Source, listUrl: string): ItemRecord[] {
  const match = new RegExp(source.match!);
  const skip = source.skip ? new RegExp(`^(${source.skip})$`) : undefined;
  const byName = new Map<string, ItemRecord>();
  for (const e of found) {
    const m = match.exec(e.url);
    if (!m) continue;
    // A file in a repository is documentation, not a page of the library's site.
    const file = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/blob\//.exec(e.url)?.[1];
    const groups = m.slice(1).filter(Boolean).map((g) => (file ? g.replace(/([a-z0-9])([A-Z])/g, '$1-$2') : g));
    const id = groups.map(slug).join('/');
    const name = groups.at(-1)!;
    if (!id || name.length > 100 || skip?.test(slug(name)) || byName.has(id)) continue;
    const og = source.image?.replace(/\{(\d)\}/g, (_, n) => m[Number(n)] ?? '');
    const image = e.image ? { url: e.image, type: 'preview' as const } : og ? { url: og, type: 'og' as const } : undefined;
    // Some indexes list Markdown twins of pages: link people to the page and keep the Markdown as docs.
    const mdTwin = !file && /\.md$/i.test(e.url) ? e.url.replace(/\.md$/i, '') : undefined;
    byName.set(id, compact({
      id: `${source.id}/${id}`,
      name: e.title ?? titleCase(name),
      description: e.description,
      kind: source.itemKind ?? 'component',
      source: source.id,
      tags: groups.length > 1 ? [groups[0]!] : undefined,
      frameworks: source.frameworks?.map((f) => ({ ...f, via: 'catalog' as const })),
      images: image ? [image] : undefined,
      links: file ? { docs: e.url, repo: `https://github.com/${file}` } : mdTwin ? { page: mdTwin, docs: e.url } : { page: e.url, docs: e.url },
      licence: source.licence,
      price: source.price === 'free' ? 'free' : undefined,
      provenanceUrl: listUrl,
    }));
  }
  return [...byName.values()].slice(0, 20_000);
}

/** llms.txt, then the sitemap, then the documentation folder of the repository. Returns [] if none lists components. */
export async function fetchComponentList(ctx: Context, source: Source): Promise<ItemRecord[]> {
  const base = source.url!.replace(/\/?$/, '/');
  const origin = new URL(base).origin;
  let failure: FetchError | undefined;
  const read = async (url: string) => {
    try {
      const res = await ctx.fetch(url, { maxBytes: 10_000_000 });
      return /text\/html/i.test(res.contentType) ? undefined : res;
    } catch (e) {
      if (!(e instanceof FetchError) || e.kind !== 'notfound') failure ??= e as FetchError;
      return undefined;
    }
  };
  const results: ItemRecord[][] = [];
  if (source.match) {
    // `list` is a page of links, or a repository whose file names are matched.
    const repo = TREE.exec(source.list!)?.[1];
    let found: Entry[], from = source.list!;
    if (repo) found = (await repoFiles(ctx, repo)).map((path) => ({ url: `https://github.com/${repo}/blob/HEAD/${path.split('/').map(encodeURIComponent).join('/')}` }));
    else {
      const res = await ctx.fetch(source.list!, { maxBytes: 20_000_000 });
      found = links(res.body, res.url);
      from = res.url;
      // A Markdown index that says "Page 1 of N" is read to the end.
      const paged = /\bPage[ \t]+(\d+)[ \t]+of[ \t]+(\d+)\b/i.exec(res.body);
      if (paged) {
        const total = Math.min(Number(paged[2]), 100);
        for (let page = Number(paged[1]) + 1; page <= total; page++) {
          const next = new URL(res.url);
          next.searchParams.set('page', String(page));
          const more = await ctx.fetch(next.href, { maxBytes: 20_000_000 });
          found.push(...links(more.body, more.url));
        }
      }
    }
    const items = matched(found, source, from);
    if (!items.length) throw new FetchError('http', `no component links found at ${source.list}`);
    return items;
  }
  if (source.list) {
    const res = await ctx.fetch(source.list);
    return components(/<loc>/.test(res.body) ? parseSitemap(res.body).map((url) => ({ url })) : parseLlms(res.body, res.url), source, res.url);
  }
  const onGithub = origin === 'https://github.com';
  for (const url of onGithub ? [] : new Set([new URL('llms.txt', base).href, `${origin}/llms.txt`])) {
    const res = await read(url);
    if (!res) continue;
    const found = components(parseLlms(res.body, res.url), source, res.url);
    results.push(found);
    if (found.length >= 3) break;
  }
  for (const url of onGithub ? [] : new Set([new URL('sitemap.xml', base).href, `${origin}/sitemap.xml`])) {
    const res = await read(url);
    if (!res || !res.body.includes('<loc>')) continue;
    let locs = parseSitemap(res.body);
    if (/<sitemapindex/.test(res.body)) {
      const children: string[] = [];
      for (const child of locs.slice(0, 4)) {
        const sub = safeLink(child) ? await read(child) : undefined;
        if (sub) children.push(...parseSitemap(sub.body));
      }
      locs = children;
    }
    results.push(components(locs.filter((u) => safeLink(u)).map((u) => ({ url: u })), source, res.url));
    break;
  }
  let best = results.sort((a, b) => b.length - a.length)[0] ?? [];
  if (best.length < 3) {
    try {
      best = await repoDocs(ctx, source);
    } catch (e) {
      if (!(e instanceof FetchError) || e.kind !== 'notfound') failure ??= e as FetchError;
    }
  }
  if (best.length < 3) {
    if (failure) throw failure;
    return [];
  }
  return best;
}
