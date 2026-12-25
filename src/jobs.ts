import type { Context, ItemRecord } from './adapters/context.js';
import { fetchComponentList } from './adapters/componentList.js';
import { fontshareFonts, fontsourceFonts, googleFonts } from './adapters/fonts.js';
import { repoLoader } from './adapters/github.js';
import { iconSets } from './adapters/iconify.js';
import { DIRECTORY_URL, directory, displayName, fetchRegistry, matchSource, type Registry, type RegistryTarget } from './adapters/registry.js';
import { sourceRecord, type RepoLookup } from './adapters/source.js';
import { FetchError } from './net/http.js';
import { safeLink } from './net/url.js';
import { compact } from './text.js';
import type { CatalogRecord, Kind, Source } from './types.js';

export interface Job {
  id: string;
  source: string;
  /** Kinds this job can produce, for updates by kind. */
  kinds: Kind[];
  run(ctx: Context): Promise<CatalogRecord[]>;
}

export interface Plan { jobs: Job[]; complete: boolean }

const REGISTRY_KINDS: Kind[] = ['component', 'block', 'template', 'hook', 'theme', 'util', 'other'];

const finish = (ctx: Context, job: string, adapter: string, items: ItemRecord[]): CatalogRecord[] =>
  items.map(({ provenanceUrl, ...record }) => ({ ...record, status: 'ok', fetchedAt: ctx.now, provenance: { adapter, job, url: provenanceUrl } }));

const feed = (source: Source, adapter: string, kind: Kind, load: (ctx: Context) => Promise<ItemRecord[]>): Job => ({
  id: `items:${source.id}`,
  source: source.id,
  kinds: [kind],
  run: async (ctx) => finish(ctx, `items:${source.id}`, adapter, await load(ctx)),
});

const registryJob = (id: string, target: RegistryTarget, optional = false): Job => ({
  id,
  source: target.source.id,
  kinds: REGISTRY_KINDS,
  run: async (ctx) => {
    try {
      return finish(ctx, id, 'shadcn-registry', await fetchRegistry(ctx, target));
    } catch (e) {
      // A catalog source that was only guessed to publish a registry simply has none.
      // Then its components are listed like those of any library.
      if (optional && e instanceof FetchError && (e.kind === 'notfound' || e.kind === 'http')) {
        return finish(ctx, id, 'component-list', await fetchComponentList(ctx, target.source as Source));
      }
      throw e;
    }
  },
});

function registryRecords(ctx: Context, job: string, sourceId: string, registries: Registry[]): CatalogRecord[] {
  return registries.map((r) => compact<CatalogRecord>({
    id: r.name,
    name: displayName(r),
    description: r.description,
    kind: 'registry' as const,
    source: sourceId,
    category: 'shadcn-registry',
    attributes: compact({ registry: r.name, urlTemplate: r.template, health: r.health, itemCount: r.itemCount }),
    links: compact({ page: r.homepage, registryItem: safeLink(r.template) ? r.template : undefined }),
    status: 'ok' as const,
    fetchedAt: ctx.now,
    provenance: { adapter: 'registry-directory', job, url: DIRECTORY_URL },
  }));
}

const guessTemplate = (source: Source) =>
  source.registry ?? (source.url && !source.url.startsWith('https://github.com/') ? `${source.url.replace(/[?#].*$/, '').replace(/\/(docs.*)?$/, '')}/r/{name}.json` : undefined);

/**
 * All the work of an update. The registry directory is read first because every registry it lists is a job.
 */
export async function planJobs(ctx: Context, sources: Source[]): Promise<Plan> {
  const jobs: Job[] = [];
  let complete = true;

  const repoLookup: RepoLookup = repoLoader(ctx);

  const directorySource = sources.find((s) => s.adapter === 'registry-directory');
  let registries: Registry[] = [];
  if (directorySource) {
    try {
      registries = await directory(ctx);
    } catch {
      complete = false;
    }
  }
  const covered = new Set<string>();

  for (const source of sources) {
    const jobId = `source:${source.id}`;
    jobs.push({ id: jobId, source: source.id, kinds: [source.kind], run: async (c) => [await sourceRecord(c, source, repoLookup)] });
    if (source.adapter === 'google-fonts') jobs.push(feed(source, 'google-fonts', 'font', googleFonts));
    else if (source.adapter === 'fontsource') jobs.push(feed(source, 'fontsource', 'font', fontsourceFonts));
    else if (source.adapter === 'fontshare') jobs.push(feed(source, 'fontshare', 'font', fontshareFonts));
    else if (source.adapter === 'iconify') jobs.push(feed(source, 'iconify', 'icon-set', iconSets));
    else if (source.adapter === 'component-list') {
      const id = `list:${source.id}`;
      jobs.push({ id, source: source.id, kinds: ['component', 'block'], run: async (c) => finish(c, id, 'component-list', source.url ? await fetchComponentList(c, source) : []) });
    }
  }

  if (directorySource) {
    const id = `items:${directorySource.id}`;
    jobs.push({
      id,
      source: directorySource.id,
      kinds: ['registry'],
      run: async (c) => registryRecords(c, id, directorySource.id, await directory(c)),
    });
    for (const registry of registries) {
      const source = matchSource(registry, sources);
      if (source) covered.add(source.id);
      jobs.push(registryJob(`registry:${registry.name}`, { id: registry.name, namespace: registry.name, template: registry.template, description: registry.description, homepage: registry.homepage, source: source ?? { id: directorySource.id } }));
    }
  }
  for (const source of sources) {
    if (covered.has(source.id) || (source.adapter !== 'shadcn-registry' && !source.registry)) continue;
    const template = guessTemplate(source);
    if (template) jobs.push(registryJob(`registry:${source.id}`, { id: source.id, template, source }, !source.registry));
  }
  return { jobs, complete };
}

