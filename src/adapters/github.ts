import { FetchError } from '../net/http.js';
import { safeLink } from '../net/url.js';
import { clean, compact } from '../text.js';
import { getJson, type Context } from './context.js';

export interface RepoInfo {
  fullName: string;
  url: string;
  description?: string;
  homepage?: string;
  stars?: number;
  pushedAt?: string;
  archived?: boolean;
  licence?: string;
  language?: string;
  topics?: string[];
  latestRelease?: { tag: string; publishedAt?: string };
  image?: string;
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const FIELDS = 'nameWithOwner url description homepageUrl stargazerCount pushedAt isArchived openGraphImageUrl licenseInfo{spdxId} primaryLanguage{name} repositoryTopics(first:10){nodes{topic{name}}} latestRelease{tagName publishedAt}';

// The generated social preview has a hash that changes over time; keep a stable form of it.
const preview = (url: string | undefined, fullName: string) =>
  url?.startsWith('https://opengraph.githubassets.com/') ? `https://opengraph.githubassets.com/1/${fullName}` : safeLink(url);

const licence = (spdx: string | undefined) => (spdx && spdx !== 'NOASSERTION' ? spdx : undefined);

export function fromGraphql(r: any): RepoInfo {
  return compact({
    fullName: r.nameWithOwner,
    url: safeLink(r.url)!,
    description: clean(r.description),
    homepage: safeLink(r.homepageUrl),
    stars: r.stargazerCount,
    pushedAt: r.pushedAt,
    archived: r.isArchived,
    licence: licence(r.licenseInfo?.spdxId),
    language: r.primaryLanguage?.name,
    topics: r.repositoryTopics?.nodes?.map((n: any) => clean(n.topic.name, 50)).filter(Boolean),
    latestRelease: r.latestRelease ? { tag: clean(r.latestRelease.tagName, 60) ?? '', publishedAt: r.latestRelease.publishedAt } : undefined,
    image: preview(r.openGraphImageUrl, r.nameWithOwner),
  });
}

export function fromRest(r: any): RepoInfo {
  return compact({
    fullName: r.full_name,
    url: safeLink(r.html_url)!,
    description: clean(r.description),
    homepage: safeLink(r.homepage),
    stars: r.stargazers_count,
    pushedAt: r.pushed_at,
    archived: r.archived,
    licence: licence(r.license?.spdx_id),
    language: r.language ?? undefined,
    topics: r.topics?.slice(0, 10).map((t: string) => clean(t, 50)).filter(Boolean),
    image: `https://opengraph.githubassets.com/1/${r.full_name}`,
  });
}

/** Looks up many repositories: GraphQL in batches with a token, else REST one by one until the limit is hit. */
export async function lookupRepos(ctx: Context, repos: string[]): Promise<Map<string, RepoInfo | FetchError>> {
  const out = new Map<string, RepoInfo | FetchError>();
  const list = [...new Set(repos)].filter((r) => REPO.test(r));
  const api = 'https://api.github.com';
  if (ctx.githubToken) {
    const headers = { authorization: `Bearer ${ctx.githubToken}`, 'content-type': 'application/json' };
    for (let i = 0; i < list.length; i += 30) {
      const batch = list.slice(i, i + 30);
      const query = `query{${batch.map((repo, n) => {
        const [owner, name] = repo.split('/');
        return `r${n}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${FIELDS}}`;
      }).join(' ')}}`;
      try {
        const res = await getJson<any>(ctx, `${api}/graphql`, { method: 'POST', body: JSON.stringify({ query }), headers, robots: false, timeoutMs: 60_000 });
        if (!res.data) throw new FetchError('http', `GitHub: ${res.errors?.[0]?.message ?? 'no data'}`);
        batch.forEach((repo, n) => out.set(repo, res.data[`r${n}`] ? fromGraphql(res.data[`r${n}`]) : new FetchError('notfound', `repository ${repo} not found`)));
      } catch (e) {
        for (const repo of batch) out.set(repo, e as FetchError);
      }
    }
    return out;
  }
  let limited: FetchError | undefined;
  for (const repo of list) {
    if (limited) {
      out.set(repo, limited);
      continue;
    }
    try {
      out.set(repo, fromRest(await getJson(ctx, `${api}/repos/${repo}`, { headers: { accept: 'application/vnd.github+json' }, robots: false })));
    } catch (e) {
      const error = e as FetchError;
      if (error.kind === 'blocked') limited = new FetchError('blocked', 'GitHub API limit without a token', error.status);
      out.set(repo, limited ?? error);
    }
  }
  return out;
}

/** Collects lookups made at about the same time into one batch. */
export function repoLoader(ctx: Context, delayMs = 500): (repo: string) => Promise<RepoInfo | FetchError | undefined> {
  const asked = new Map<string, Promise<RepoInfo | FetchError | undefined>>();
  let queue: { repo: string; done: (v: RepoInfo | FetchError | undefined) => void }[] = [];
  let timer: NodeJS.Timeout | undefined;
  const flush = async () => {
    clearTimeout(timer);
    timer = undefined;
    const batch = queue;
    queue = [];
    const found = await lookupRepos(ctx, batch.map((b) => b.repo)).catch((e: FetchError) => new Map(batch.map((b) => [b.repo, e])));
    for (const b of batch) b.done(found.get(b.repo));
  };
  return (repo) => {
    let p = asked.get(repo);
    if (!p) {
      asked.set(repo, (p = new Promise((done) => queue.push({ repo, done }))));
      if (queue.length >= 30) void flush();
      else timer ??= setTimeout(flush, delayMs);
    }
    return p;
  };
}

/** owner/name of a GitHub URL as packages write it (git+https, ssh, "github:owner/name"). */
export const repoOf = (url: string | undefined) => /(?:github\.com[/:]|^github:)([\w.-]+\/[\w.-]+?)(?:\.git)?(?:[#?/]|$)/.exec(url ?? '')?.[1];
