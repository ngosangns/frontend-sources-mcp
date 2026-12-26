import { FetchError } from '../net/http.js';
import { safeLink } from '../net/url.js';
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

export interface RegistryTarget { id: string; namespace?: string; template: string; description?: string; homepage?: string; source: Source | { id: string; frameworks?: Framework[]; licence?: string; price?: Source['price'] } }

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
    const install = target.namespace ? `${target.namespace}/${name}` : safeLink(target.template.replace('{name}', encodeURIComponent(name)).replace('{style}', 'new-york'));
    out.push(compact({
      id: `${target.namespace ?? target.id}/${name}`,
      name,
      title: clean(item.title, 120),
      description,
      kind: TYPES[type] ?? 'other',
      source: source.id,
      category: list(item.categories, 1)?.[0],
      tags: list(item.categories, 8),
      frameworks,
      attributes: compact({
        registry: target.namespace,
        type: clean(item.type, 40),
        dependencies: list(item.dependencies),
        registryDependencies: list(item.registryDependencies),
      }),
      images: metaImages(item, indexUrl),
      links: compact({
        docs: safeLink(item.docs) ?? safeLink(item.meta?.docs) ?? safeLink(item.meta?.links?.docs),
        registryItem: safeLink(target.template.replace('{name}', encodeURIComponent(name)).replace('{style}', 'new-york')),
        install: install && !/[\s"'`$;&|<>\\]/.test(install) ? `npx shadcn@latest add ${install}` : undefined,
      }),
      licence: source.licence,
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

/** Fetches a registry index: `{name}` = registry, as the shadcn CLI publishes it. */
export async function fetchRegistry(ctx: Context, target: RegistryTarget): Promise<ItemRecord[]> {
  const styles = target.template.includes('{style}') ? ['new-york', 'default', 'new-york-v4'] : [''];
  let failure: unknown;
  for (const style of styles) {
    for (const name of ['registry', 'index']) {
      const url = target.template.replace('{name}', name).replace('{style}', style);
      try {
        return await checkPreviews(ctx, condense(parseRegistry(await getJson(ctx, url), target, url), target));
      } catch (e) {
        failure ??= e;
        // Only a missing or malformed file is worth another guess.
        if (e instanceof FetchError && !['notfound', 'http'].includes(e.kind)) throw e;
      }
    }
  }
  throw failure;
}

export const displayName = (r: Registry) => titleCase(r.name.slice(1));
