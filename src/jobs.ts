import type { Context, ItemRecord } from './adapters/context.js';
import { fetchComponentList } from './adapters/componentList.js';
import { bunnyFonts, fontshareFonts, fontsourceFonts, googleFonts } from './adapters/fonts.js';
import { fetchLlmsComponents } from './adapters/llmsComponents.js';
import { fetchGitHubCollection } from './adapters/githubCollection.js';
import { fetchMarkdownCatalog } from './adapters/markdownCatalog.js';
import { lookupRepos, repoLoader, type RepoInfo } from './adapters/github.js';
import { iconSets } from './adapters/iconify.js';
import { DIRECTORY_URL, directory, displayName, fetchGitHubRegistry, fetchRegistry, matchSource, type Registry, type RegistryTarget } from './adapters/registry.js';
import { sourceRecord, type RepoLookup } from './adapters/source.js';
import { FetchError } from './net/http.js';
import { safeLink } from './net/url.js';
import { loadOverrides, type RegistryOverride } from './overrides.js';
import { sortStyles, type Style } from './styles.js';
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

const finish = (ctx: Context, job: string, adapter: string, items: ItemRecord[], styles?: Style[]): CatalogRecord[] =>
  items.map(({ provenanceUrl, ...record }) => ({
    ...record,
    styles: record.styles?.length ? record.styles : styles?.length ? sortStyles(styles) : undefined,
    status: 'ok',
    fetchedAt: ctx.now,
    provenance: { adapter, job, url: provenanceUrl },
  }));

const feed = (source: Source, adapter: string, kind: Kind, load: (ctx: Context) => Promise<ItemRecord[]>): Job => ({
  id: `items:${source.id}`,
  source: source.id,
  kinds: [kind],
  run: async (ctx) => finish(ctx, `items:${source.id}`, adapter, await load(ctx), source.styles),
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

function registryRecords(ctx: Context, job: string, sourceId: string, registries: Registry[], overrides: Map<string, RegistryOverride>, repos: Map<string, RepoInfo | FetchError>): CatalogRecord[] {
  return registries.map((r) => {
    const override = overrides.get(r.name);
    const info = override?.repo ? repos.get(override.repo) : undefined;
    const licence = info && !(info instanceof Error) ? info.licence : undefined;
    return compact<CatalogRecord>({
      id: r.name,
      name: displayName(r),
      description: r.description,
      kind: 'registry' as const,
      source: sourceId,
      category: 'shadcn-registry',
      styles: override?.styles,
      attributes: compact({ registry: r.name, urlTemplate: r.template, health: r.health, itemCount: r.itemCount, repo: override?.repo }),
      links: compact({
        page: r.homepage,
        registryItem: safeLink(r.template) ? r.template : undefined,
        repo: override?.repo ? `https://github.com/${override.repo}` : undefined,
      }),
      licence,
      status: 'ok' as const,
      fetchedAt: ctx.now,
      provenance: { adapter: 'registry-directory', job, url: DIRECTORY_URL },
    });
  });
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
  const allOverrides = loadOverrides();
  const overrides = new Map<string, RegistryOverride>();
  for (const registry of registries) {
    const override = allOverrides[registry.name];
    if (override && (override.repo || override.styles?.length)) overrides.set(registry.name, override);
  }
  const overrideRepos = [...new Set([...overrides.values()].map((o) => o.repo).filter((r): r is string => Boolean(r)))];
  const repoInfos = overrideRepos.length ? await lookupRepos(ctx, overrideRepos).catch(() => new Map<string, RepoInfo | FetchError>()) : new Map<string, RepoInfo | FetchError>();
  const repoLicence = (repo: string | undefined) => {
    const info = repo ? repoInfos.get(repo) : undefined;
    return info && !(info instanceof Error) ? info.licence : undefined;
  };
  const covered = new Set<string>();

  for (const source of sources) {
    const jobId = `source:${source.id}`;
    jobs.push({ id: jobId, source: source.id, kinds: [source.kind], run: async (c) => [await sourceRecord(c, source, repoLookup)] });
    if (source.adapter === 'google-fonts') jobs.push(feed(source, 'google-fonts', 'font', googleFonts));
    else if (source.adapter === 'fontsource') jobs.push(feed(source, 'fontsource', 'font', fontsourceFonts));
    else if (source.adapter === 'fontshare') jobs.push(feed(source, 'fontshare', 'font', fontshareFonts));
    else if (source.adapter === 'bunny-fonts') jobs.push(feed(source, 'bunny-fonts', 'font', bunnyFonts));
    else if (source.adapter === 'iconify') jobs.push(feed(source, 'iconify', 'icon-set', iconSets));
    else if (source.adapter === 'llms-components') {
      const id = `items:${source.id}`;
      jobs.push({ id, source: source.id, kinds: ['component'], run: async (c) => finish(c, id, 'llms-components', await fetchLlmsComponents(c, source), source.styles) });
    }
    else if (source.adapter === 'component-list') {
      const id = `list:${source.id}`;
      jobs.push({ id, source: source.id, kinds: source.itemKind ? [source.itemKind] : ['component', 'block'], run: async (c) => finish(c, id, 'component-list', source.url ? await fetchComponentList(c, source) : [], source.styles) });
    }
    else if (source.adapter === 'github-collection') {
      const id = `items:${source.id}`;
      const kinds = [...new Set(source.parts?.map((p) => p.kind) ?? ['other'])] as Kind[];
      jobs.push({ id, source: source.id, kinds, run: async (c) => finish(c, id, 'github-collection', await fetchGitHubCollection(c, source)) });
    }
    else if (source.adapter === 'markdown-catalog') {
      const id = `items:${source.id}`;
      const kinds = [...new Set(source.sections?.map((p) => p.kind) ?? ['component'])] as Kind[];
      jobs.push({ id, source: source.id, kinds, run: async (c) => finish(c, id, 'markdown-catalog', await fetchMarkdownCatalog(c, source)) });
    }
  }

  if (directorySource) {
    const id = `items:${directorySource.id}`;
    jobs.push({
      id,
      source: directorySource.id,
      kinds: ['registry'],
      run: async (c) => registryRecords(c, id, directorySource.id, await directory(c), overrides, repoInfos),
    });
    for (const registry of registries) {
      const source = matchSource(registry, sources);
      if (source) covered.add(source.id);
      const override = overrides.get(registry.name);
      const styles = override?.styles ?? source?.styles;
      jobs.push(registryJob(`registry:${registry.name}`, {
        id: registry.name,
        namespace: registry.name,
        template: registry.template,
        description: registry.description,
        homepage: registry.homepage,
        repo: override?.repo,
        styles,
        licence: repoLicence(override?.repo),
        source: source ?? { id: directorySource.id },
      }));
    }
  }
  for (const source of sources) {
    if (covered.has(source.id) || (source.adapter !== 'shadcn-registry' && !source.registry)) continue;
    const template = guessTemplate(source);
    if (template) {
      jobs.push(registryJob(`registry:${source.id}`, { id: source.id, template, source, repo: source.repo, styles: source.styles }, !source.registry));
    } else if (source.adapter === 'shadcn-registry' && source.repo) {
      // A registry whose only home is a GitHub repository: read its index or item files there.
      const id = `registry:${source.id}`;
      jobs.push({
        id, source: source.id, kinds: REGISTRY_KINDS,
        run: async (c) => finish(c, id, 'shadcn-registry', await fetchGitHubRegistry(c, { id: source.id, template: source.url ?? `https://github.com/${source.repo}`, repo: source.repo, source, styles: source.styles })),
      });
    }
  }
  return { jobs, complete };
}

