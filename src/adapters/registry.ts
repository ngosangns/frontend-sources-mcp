import { FetchError } from '../net/http.js';
import { safeLink } from '../net/url.js';
import { sortStyles, type Style } from '../styles.js';
import { clean, compact, titleCase } from '../text.js';
import type { Framework, Kind, Source } from '../types.js';
import { getJson, once, type Context, type ItemRecord } from './context.js';

export const DIRECTORY_URL = 'https://ui.shadcn.com/r/registries.json';

export interface Registry { name: string; homepage?: string; template: string; description?: string; health?: string; itemCount?: number }

export function parseDirectory(data: any[]): Registry[] {
  const out: Registry[] = [];
  for (const r of data) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
    const name = typeof r.name === 'string' && /^@[\w.-]+$/.test(r.name) ? r.name : undefined;
    const template = typeof r.url === 'string' && r.url.includes('{name}') && safeLink(r.url.replace('{name}', 'x').replace('{style}', 'x')) ? r.url : undefined;
    if (!name || !template) continue;
    out.push(compact({ name, template, homepage: safeLink(r.homepage), description: clean(r.description), health: clean(r.health?.status, 20), itemCount: r.ranking?.itemCount }));
  }
  return out;
}

export const directory = once(async (ctx) => parseDirectory(await getJson(ctx, DIRECTORY_URL)));

const SHARED_HOSTS = /^(github\.com|raw\.githubusercontent\.com|gist\.githubusercontent\.com|cdn\.jsdelivr\.net|unpkg\.com|npmjs\.com)$/;

/** The path of a site's front page as a source or registry states it: "" for the root, "/ui" for a sub-site. */
const siteOf = (url: string | undefined) => {
  try {
    return new URL(url!).pathname.replace(/\/(docs(\/.*)?)?$/, '').toLowerCase();
  } catch {
    return '';
  }
};

const hostOf = (url: string | undefined) => {
  try {
    return new URL(url!).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
};

/** The catalog source a directory registry belongs to (same site, or same repository on a shared host). */
export function matchSource(registry: Registry, sources: Source[]): Source | undefined {
  const host = hostOf(registry.homepage) ?? hostOf(registry.template);
  if (!host) return;
  if (SHARED_HOSTS.test(host)) {
    const text = `${registry.homepage} ${registry.template}`.toLowerCase();
    return sources.find((s) => s.repo && text.includes(`/${s.repo.toLowerCase()}/`));
  }
  // One host can carry several registries (ui.shadcn.com/oidc is not shadcn/ui), so the site's path counts too.
  const path = siteOf(registry.homepage);
  return sources.find((s) => s.adapter !== 'registry-directory' && hostOf(s.url) === host && (!registry.homepage || siteOf(s.url) === path));
}

const TYPES: Record<string, Kind> = {
  ui: 'component', component: 'component', block: 'block', page: 'template', hook: 'hook', theme: 'theme', style: 'theme',
  font: 'theme', base: 'theme', lib: 'util', file: 'other', item: 'other',
};
/** Demos and internals of a registry: not things one installs on purpose. */
const SKIP = new Set(['example', 'internal', 'test', 'demo']);

const HINTS: [RegExp, string][] = [
  [/^(solid-js|@kobalte\/|@corvu\/|@ark-ui\/solid|lucide-solid|@tanstack\/solid|solid-motion)/, 'solid'],
  [/^(vue$|reka-ui|radix-vue|lucide-vue|@vueuse\/|@ark-ui\/vue|motion-v|@tanstack\/vue)/, 'vue'],
  [/^(svelte$|bits-ui|@lucide\/svelte|lucide-svelte|@ark-ui\/svelte|svelte-)/, 'svelte'],
  [/^(react$|react-dom|react-native|@radix-ui\/react|radix-ui$|lucide-react|framer-motion|@base-ui|next$|react-)/, 'react'],
  [/^(astro$|@lucide\/astro|lucide-astro)/, 'astro'],
  [/^(@angular\/)/, 'angular'],
];

/** Frameworks of one item from its dependencies and file names; empty if nothing says. */
export function itemFrameworks(item: any): string[] {
  const found = new Set<string>();
  const files: string[] = (Array.isArray(item.files) ? item.files : []).map((f: any) => String(f?.path ?? f));
  for (const f of files) {
    const ext = /\.(vue|svelte|astro)$/.exec(f)?.[1];
    if (ext) found.add(ext);
  }
  for (const dep of Array.isArray(item.dependencies) ? item.dependencies : []) {
    for (const [re, name] of HINTS) if (re.test(String(dep))) found.add(name);
  }
  // .tsx can be React or Solid; without a Solid hint it is React.
  if (!found.size && files.some((f) => /\.(tsx|jsx)$/.test(f))) found.add('react');
  return [...found];
}

const list = (v: unknown, max = 25) => (Array.isArray(v) ? (v.slice(0, max).map((x) => clean(x, 200)).filter(Boolean) as string[]) : undefined);

export interface RegistryTarget {
  id: string;
  namespace?: string;
  template: string;
  description?: string;
  homepage?: string;
  /** Public GitHub repository used as a fallback when the registry's own site cannot be read. */
  repo?: string;
  /** The repository's own licence, used when the repository is the source of the items. */
  licence?: string;
  styles?: Style[];
  /** Root registry.json of a GitHub repository: items install as owner/repo/item. */
  gitHub?: boolean;
  /** Raw item file URL by item name, when the repository keeps one file per item. */
  itemUrls?: Record<string, string>;
  source: Source | { id: string; frameworks?: Framework[]; licence?: string; price?: Source['price']; styles?: Style[] };
}

export function parseRegistry(data: any, target: RegistryTarget, indexUrl: string): ItemRecord[] {
  const items: any[] = Array.isArray(data) ? data : data?.items;
  if (!Array.isArray(items)) throw new FetchError('http', 'registry index has no items');
  const seen = new Set<string>();
  const { source } = target;
  const known = source.frameworks?.filter((f) => ['react', 'vue', 'svelte', 'solid', 'astro', 'angular'].includes(f.name));
  // What the rest of the registry says, for items that do not say themselves.
  const majority = new Map<string, number>();
  for (const item of items.slice(0, 2000)) for (const f of itemFrameworks(item ?? {})) majority.set(f, (majority.get(f) ?? 0) + 1);
  const fallback = ['solid', 'vue', 'svelte', 'astro', 'angular'].find((f) => (majority.get(f) ?? 0) > items.length * 0.05);

  const out: ItemRecord[] = [];
  for (const item of items) {
    const name = clean(item?.name, 120);
    const type = String(item?.type ?? '').replace(/^registry:/, '');
    if (!name || SKIP.has(type) || seen.has(name)) continue;
    let description = clean(item.description);
    if (description === name) description = undefined;
    // Some registries file their demos under another type; those carry no description of their own.
    if (/-(demo|example)$/.test(name) && !description) continue;
    seen.add(name);
    const own = itemFrameworks(item);
    let frameworks: Framework[];
    if (known?.length === 1) frameworks = [{ ...known[0]!, via: 'catalog' }];
    else if (fallback === 'solid') frameworks = [{ name: 'solid', via: 'inferred' }];
    else frameworks = (own.length ? own : fallback ? [fallback] : []).map((f) => ({ name: f, via: 'inferred' as const }));
    const registryItem = safeLink(target.itemUrls?.[name] ?? target.template.replace('{name}', encodeURIComponent(name)).replace('{style}', 'new-york'));
    const install = target.gitHub && target.repo ? `${target.repo}/${name}` : target.repo ? registryItem : target.namespace ? `${target.namespace}/${name}` : registryItem;
    out.push(compact({
      id: `${target.namespace ?? target.id}/${name}`,
      name,
      title: clean(item.title, 120),
      description,
      kind: TYPES[type] ?? 'other',
      source: source.id,
      category: list(item.categories, 1)?.[0],
      tags: list(item.categories, 8),
      styles: target.styles?.length ? sortStyles(target.styles) : undefined,
      frameworks,
      attributes: compact({
        registry: target.namespace,
        registryRepo: target.repo,
        type: clean(item.type, 40),
        dependencies: list(item.dependencies),
        registryDependencies: list(item.registryDependencies),
      }),
      images: metaImages(item, indexUrl),
      links: compact({
        docs: safeLink(item.docs) ?? safeLink(item.meta?.docs) ?? safeLink(item.meta?.links?.docs),
        registryItem,
        repo: target.repo ? `https://github.com/${target.repo}` : undefined,
        install: install && !/[\s"'`$;&|<>\\]/.test(install) ? `npx shadcn@latest add ${install}` : undefined,
      }),
      licence: target.licence ?? source.licence,
      price: source.price === 'free' ? 'free' : undefined,
      provenanceUrl: indexUrl,
    }));
  }
  return out;
}

const GLYPH_REGISTRY = /\d[\d,]*\+?\s+(free\s+)?([\w-]+\s+){0,3}(icons|logos|flags)\b|\bSVG logos\b|\bcollection of ([\w-]+\s+){0,4}(icons|logos)\b|^Animated (?![\w\s]*components)[\w\s]*icons\b/i;
const GLYPH_ITEM = /^.{0,80}\b(icon|logo|flag)( component)?( (for|in) (react|vue|svelte|solid))?\.?$|^(animated|hand-drawn)\b.{0,80}\bicon\b|\bicon set\b/i;

/** True for an item that is one glyph: an icon, a logo, a flag. */
const isGlyph = (i: ItemRecord) =>
  /^(icons?|logos?|flags?)-|-(icon|logo)$/.test(i.name) || GLYPH_ITEM.test(i.description ?? '') || Boolean(i.tags?.some((t) => /^(icons?|logos?|flags?)$/i.test(t)));

/**
 * The catalog lists icons by set, not one by one: a registry's glyphs become a single icon-set record.
 * A mirror of other registries (every description prefixed "[registry]") adds nothing and is left out.
 */
export function condense(items: ItemRecord[], target: RegistryTarget): ItemRecord[] {
  if (items.length >= 200 && items.filter((i) => /^\[[^\]]+\]/.test(i.description ?? '')).length > items.length / 2) return [];
  if (items.length < 100) return items;
  const whole = GLYPH_REGISTRY.test(target.description ?? '');
  const glyphs = whole ? items : items.filter(isGlyph);
  if (glyphs.length < 100) return items;
  const first = glyphs[0]!;
  const set = compact({
    id: `${target.namespace ?? target.id}/icons`,
    name: `${titleCase((target.namespace ?? target.id).replace(/^@/, ''))} icons`,
    description: target.description,
    kind: 'icon-set' as const,
    source: first.source,
    frameworks: first.frameworks,
    attributes: compact({ registry: target.namespace, total: glyphs.length, samples: glyphs.slice(0, 8).map((g) => g.name) }),
    links: compact({ page: target.homepage, registryItem: first.links.registryItem, install: first.links.install }),
    licence: first.licence,
    price: first.price,
    provenanceUrl: first.provenanceUrl,
  });
  return [...(whole ? [] : items.filter((i) => !isGlyph(i) && i.id !== set.id)), set];
}

const PREVIEW_KEY = /image|preview|thumb|screenshot|poster|cover|^og$|^light$|^src$/i;

/** Picture links an item or its meta states under a preview-like key. */
export function metaImages(item: any, base: string): ItemRecord['images'] {
  const urls: string[] = [];
  const walk = (value: unknown, preview: boolean, depth: number) => {
    if (typeof value === 'string') {
      if (preview && /\.(png|jpe?g|webp|gif|svg|avif)(\?|$)/i.test(value)) {
        const url = safeLink(value, base);
        if (url) urls.push(url);
      }
    } else if (value && typeof value === 'object' && depth < 3) {
      for (const [k, v] of Object.entries(value).slice(0, 20)) walk(v, preview || PREVIEW_KEY.test(k), depth + 1);
    }
  };
  for (const key of ['image', 'images', 'preview', 'thumbnail', 'screenshot', 'poster']) walk(item?.[key], true, 0);
  walk(item?.meta, false, 0);
  const found = [...new Set(urls)].slice(0, 2).map((url) => ({ url, type: 'preview' as const }));
  return found.length ? found : undefined;
}

/** Preview links in item metadata are often stale: keep only those that answer with an image. */
async function checkPreviews(ctx: Context, items: ItemRecord[]): Promise<ItemRecord[]> {
  await Promise.all(items.filter((i) => i.images).map(async (item) => {
    const live = await Promise.all(item.images!.map((image) =>
      ctx.fetch(image.url, { method: 'HEAD' }).then((r) => !r.contentType || r.contentType.startsWith('image/'), () => false)));
    item.images = item.images!.filter((_, n) => live[n]);
    if (!item.images.length) delete item.images;
  }));
  return items;
}

const GITHUB_INDEXES = ['registry.json', 'public/r/registry.json', 'r/registry.json', 'public/registry.json', 'public/r/index.json', 'r/index.json'];
const RAW = (repo: string, path: string) => `https://raw.githubusercontent.com/${repo}/HEAD/${path.replace(/^\/+/, '')}`;

/** Parses an index file found in a GitHub repository; a root registry.json follows the GitHub registry layout. */
function githubIndex(target: RegistryTarget, repo: string, path: string, data: any): { target: RegistryTarget; items: ItemRecord[] } | undefined {
  const url = RAW(repo, path);
  const root = path === 'registry.json';
  const inR = /(^|\/)(public\/)?r\/(?:[^/]+\/)*(registry|index)\.json$/.test(path);
  // A root registry.json is the GitHub registry itself: items install as owner/repo/item.
  const template = root ? url : inR ? url.replace(/(registry|index)\.json$/, '{name}.json') : url;
  const fromGitHub: RegistryTarget = { ...target, gitHub: root, template };
  const items = condense(parseRegistry(data, fromGitHub, url), fromGitHub);
  return items.length ? { target: fromGitHub, items } : undefined;
}

/** The files of a repository through the GitHub API; only used after the usual index paths were missing. */
async function repoPaths(ctx: Context, repo: string): Promise<string[]> {
  const headers: Record<string, string> = { accept: 'application/vnd.github+json' };
  if (ctx.githubToken) headers.authorization = `Bearer ${ctx.githubToken}`;
  const data = await getJson<{ tree?: { path: string; type: string }[]; truncated?: boolean }>(ctx, `https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`, { headers, robots: false, maxBytes: 40_000_000 });
  return (data.tree ?? []).filter((e) => e.type === 'blob').map((e) => e.path);
}

/** Reads one file per item from a repository's registry/ folder or registry-item.json files. */
async function fetchGitHubItems(ctx: Context, target: RegistryTarget, repo: string, paths: string[]): Promise<ItemRecord[] | undefined> {
  const files = [...new Set([
    ...paths.filter((p) => /\/registry-item\.json$/.test(p)),
    ...paths.filter((p) => /(^|\/)(public\/)?registry\/.*\.json$/.test(p) && !/(package|tsconfig|components|index)\.json$/.test(p) && !/\/colors\/[^/]+\.json$/.test(p)),
    ...paths.filter((p) => /(^|\/)(public\/)?r\/[^/]+\.json$/.test(p) && !/(registry|index)\.json$/.test(p)),
  ])].sort().slice(0, 120);
  if (!files.length) return undefined;
  let next = 0;
  const found: { item: any; url: string }[] = [];
  const worker = async () => {
    for (let path = files[next++]; path; path = files[next++]) {
      try {
        const url = RAW(repo, path);
        const data = await getJson<any>(ctx, url);
        const items = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : data && typeof data === 'object' && typeof data.name === 'string' && typeof data.type === 'string' ? [data] : [];
        for (const item of items) if (typeof item?.name === 'string' && typeof item?.type === 'string') found.push({ item, url });
      } catch {
        // A stray JSON file in the folder is not an item.
      }
    }
  };
  await Promise.all([worker(), worker()]);
  if (!found.length) return undefined;
  const itemUrls: Record<string, string> = {};
  for (const f of found) itemUrls[f.item.name] ??= f.url;
  const provenance = `https://github.com/${repo}/tree/HEAD`;
  const fromGitHub: RegistryTarget = { ...target, itemUrls, template: provenance };
  const items = condense(parseRegistry({ items: found.map((f) => f.item) }, fromGitHub, provenance), fromGitHub);
  return items.length ? checkPreviews(ctx, items) : undefined;
}

/** Reads a registry from the author's public GitHub repository: a root registry.json (GitHub registry layout), a built index, or item files. */
export async function fetchGitHubRegistry(ctx: Context, target: RegistryTarget): Promise<ItemRecord[]> {
  const repo = target.repo!;
  let failure: FetchError | undefined;
  const loadIndex = async (path: string) => {
    const url = RAW(repo, path);
    try {
      let data: any = await getJson(ctx, url);
      // A root registry.json may name other files with `include` instead of holding the items itself.
      if (!Array.isArray(data?.items) && Array.isArray(data?.include)) {
        const base = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
        const items: any[] = [];
        for (const included of data.include.slice(0, 30)) {
          if (typeof included !== 'string') continue;
          const parts: string[] = [];
          for (const part of (base + included).split('/')) {
            if (part === '..') parts.pop();
            else if (part && part !== '.') parts.push(part);
          }
          const sub = await getJson<any>(ctx, RAW(repo, parts.join('/')));
          if (Array.isArray(sub?.items)) items.push(...sub.items);
          else if (Array.isArray(sub)) items.push(...sub);
        }
        data = { ...data, items };
      }
      const parsed = githubIndex(target, repo, path, data);
      if (!parsed) throw new FetchError('http', 'no items in the repository registry');
      return parsed;
    } catch (e) {
      failure ??= e as FetchError;
      if (e instanceof FetchError && !['notfound', 'http'].includes(e.kind)) throw e;
      return undefined;
    }
  };
  for (const path of GITHUB_INDEXES) {
    const found = await loadIndex(path);
    if (found) return await checkPreviews(ctx, found.items);
  }
  // The index may live in a sub-site (apps/www/public/r/registry.json) or items in a registry/ folder.
  let paths: string[] | undefined;
  try {
    paths = await repoPaths(ctx, repo);
  } catch (e) {
    if (e instanceof FetchError && !['notfound', 'http'].includes(e.kind)) throw e;
    failure ??= e as FetchError;
  }
  if (paths?.length) {
    const indexes = paths
      .filter((p) => /(^|\/)(public\/)?r\/(?:[^/]+\/)*(registry|index)\.json$/.test(p))
      .sort((a, b) => (/(registry|index)\.json$/.test(b) ? 1 : 0) - (/(registry|index)\.json$/.test(a) ? 1 : 0) || a.length - b.length || (a < b ? -1 : 1));
    let best: { target: RegistryTarget; items: ItemRecord[] } | undefined;
    for (const path of indexes.slice(0, 8)) {
      const found = await loadIndex(path);
      if (found && (!best || found.items.length > best.items.length)) best = found;
    }
    if (best) return await checkPreviews(ctx, best.items);
    const items = await fetchGitHubItems(ctx, target, repo, paths);
    if (items) return items;
  }
  throw failure ?? new FetchError('notfound', 'no registry index in the repository');
}

/** Fetches a registry index: `{name}` = registry, as the shadcn CLI publishes it. */
export async function fetchRegistry(ctx: Context, target: RegistryTarget): Promise<ItemRecord[]> {
  const styles = target.template.includes('{style}') ? ['new-york', 'default', 'new-york-v4'] : [''];
  let failure: unknown;
  let origin = '';
  try {
    origin = new URL(target.template).origin;
  } catch {
    // No usable origin: only the GitHub fallback can answer.
  }
  const urls: string[] = [];
  for (const style of styles) for (const name of ['registry', 'index']) urls.push(target.template.replace('{name}', name).replace('{style}', style));
  // A 404 on the old pattern may mean the registry moved its index.
  for (const path of ['/registry.json', '/r/registry.json', '/r/index.json']) if (origin && !urls.includes(origin + path)) urls.push(origin + path);
  let empty: ItemRecord[] | undefined;
  for (const url of urls) {
    try {
      const items = await checkPreviews(ctx, condense(parseRegistry(await getJson(ctx, url), target, url), target));
      if (items.length || !target.repo) return items;
      empty = items;
    } catch (e) {
      failure ??= e;
      const missing = e instanceof FetchError && ['notfound', 'http'].includes(e.kind);
      // Only a missing or malformed file is worth another guess, or the author's repository when the site refuses.
      if (!missing) {
        if (!target.repo) throw e;
        break;
      }
    }
  }
  if (target.repo) {
    try {
      return await fetchGitHubRegistry(ctx, target);
    } catch (e) {
      // The site's own refusal still says why nothing was read.
      if (failure && !empty) throw failure;
      throw e;
    }
  }
  if (empty) return empty;
  throw failure;
}

export const displayName = (r: Registry) => titleCase(r.name.slice(1));
