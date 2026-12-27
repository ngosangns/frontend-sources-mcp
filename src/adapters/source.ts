import { FetchError } from '../net/http.js';
import { safeLink } from '../net/url.js';
import { compact } from '../text.js';
import type { CatalogRecord, Framework, Source, Status } from '../types.js';
import type { Context, ItemRecord } from './context.js';
import { fontById } from './fonts.js';
import { repoOf, type RepoInfo } from './github.js';
import { fetchPackage, type PackageInfo } from './npm.js';
import { fetchPage, type PageMeta } from './page.js';

const reason = (e: unknown) => (e as Error).message.slice(0, 200);

function mergeFrameworks(catalog: Framework[] = [], peers: Framework[] = []): Framework[] {
  const out: Framework[] = catalog.map((f) => {
    const peer = peers.find((p) => p.name === f.name);
    return peer ? { ...peer } : { ...f, via: 'catalog' };
  });
  return [...out, ...peers.filter((p) => !out.some((f) => f.name === p.name))];
}

export type RepoLookup = (repo: string) => Promise<RepoInfo | FetchError | undefined>;

/** The record of a source itself: its own page, repository and npm package. */
export async function sourceRecord(ctx: Context, source: Source, repoLookup: RepoLookup): Promise<CatalogRecord> {
  const errors: Record<string, string> = {};
  let refused = false;
  const failed = (part: string, e: unknown) => {
    errors[part] = reason(e);
    if (e instanceof FetchError && e.refused) refused = true;
  };
  let page: PageMeta | undefined;
  let repo: RepoInfo | undefined;
  let pkg: PackageInfo | undefined;
  let font: ItemRecord | undefined;

  const isFamily = source.adapter === 'google-font-family' || source.adapter === 'fontshare-family';
  const onGithub = source.url?.startsWith('https://github.com/');
  await Promise.all([
    (async () => {
      // Specimen pages of one family are script shells with the site's generic text; the feed has the facts.
      if (!source.url || onGithub || isFamily) return;
      try {
        page = await fetchPage(ctx, source.url);
      } catch (e) {
        failed('page', e);
      }
    })(),
    (async () => {
      if (source.npm?.[0]) {
        try {
          pkg = await fetchPackage(ctx, source.npm[0]);
        } catch (e) {
          failed('npm', e);
        }
      }
      // Where the catalog names no repository, the package does.
      const name = source.repo ?? repoOf(pkg?.repository);
      if (!name) return;
      const found = await repoLookup(name);
      if (found instanceof Error) failed('repo', found);
      else repo = found;
    })(),
    (async () => {
      if (!isFamily) return;
      try {
        font = await fontById(ctx, source.adapter === 'google-font-family' ? 'google' : 'fontshare', source.name);
        if (!font) errors.font = 'family not found in the font feed';
      } catch (e) {
        failed('font', e);
      }
    })(),
  ]);

  const got = Boolean(page || repo || pkg || font);
  let status: Status = 'ok';
  let statusReason: string | undefined;
  if (!got) {
    status = refused ? 'blocked' : 'error';
    statusReason = Object.entries(errors).map(([k, v]) => `${k}: ${v}`).join('; ') || (source.url ? 'nothing to fetch' : 'no URL in the catalog');
  } else if (Object.keys(errors).length) {
    statusReason = `partly read (${Object.entries(errors).map(([k, v]) => `${k}: ${v}`).join('; ')})`;
  }

  const images = [
    ...(page?.image ? [{ url: page.image, type: 'og' as const }] : []),
    ...(repo?.image ? [{ url: repo.image, type: 'social' as const }] : []),
    ...(font?.images ?? []),
  ];
  const vietnamese = source.vietnamese ?? (font?.attributes?.vietnamese as boolean | undefined);

  const record: CatalogRecord = compact({
    id: source.id,
    name: source.name,
    title: page?.title,
    description: font?.description ?? page?.description ?? repo?.description ?? pkg?.description,
    kind: source.kind,
    source: source.id,
    category: source.group,
    tags: [...new Set([...(repo?.topics ?? []), ...(pkg?.keywords ?? []), ...(font?.tags ?? [])])].slice(0, 15),
    styles: source.styles,
    frameworks: mergeFrameworks(source.frameworks, pkg?.frameworks),
    attributes: compact({
      catalogNote: source.note,
      ...font?.attributes,
      fontCategory: font?.category,
      sameAs: font?.id,
      vietnamese,
      package: pkg?.name,
      version: pkg?.version,
      peerDependencies: pkg?.peerDependencies,
      deprecated: pkg?.deprecated,
      stars: repo?.stars,
      pushedAt: repo?.pushedAt,
      archived: repo?.archived,
      latestRelease: repo?.latestRelease,
      language: repo?.language,
      fetchErrors: errors,
    }),
    images,
    links: compact({
      page: safeLink(source.url),
      repo: repo?.url ?? (source.repo ? `https://github.com/${source.repo}` : undefined),
      npm: pkg ? `https://www.npmjs.com/package/${pkg.name}` : undefined,
      install: pkg ? `npm install ${pkg.name}` : font?.links.install,
      css: font?.links.css,
    }),
    licence: source.licence ?? font?.licence ?? pkg?.licence ?? repo?.licence,
    price: source.price ?? (font ? 'free' : undefined),
    status,
    statusReason,
    fetchedAt: ctx.now,
    provenance: compact({ adapter: isFamily ? source.adapter : 'source', job: `source:${source.id}`, url: page?.url ?? repo?.url ?? (pkg ? `https://registry.npmjs.org/${pkg.name}` : source.url) }),
  });
  // compact() drops an empty object; links is required even when there is nothing to link.
  record.links ??= {};
  return record;
}
