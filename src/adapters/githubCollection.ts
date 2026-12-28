import { safeLink } from '../net/url.js';
import { clean, compact, slug, titleCase } from '../text.js';
import type { CollectionPart, Source } from '../types.js';
import { getJson, type Context, type ItemRecord } from './context.js';

const TREE = /^https:\/\/api\.github\.com\/repos\/([\w.-]+\/[\w.-]+)\/git\/trees\/HEAD(?:\?recursive=1)?$/;
const LICENSE_FILE = /^LICEN[CS]E(\.(txt|md|markdown))?$/i;

/** SPDX id of a licence text, for the families these folders use. */
export function licenceOf(text: string): string | undefined {
  if (/Apache License\s+Version 2\.0|apache\.org\/licenses\/LICENSE-2\.0/i.test(text)) return 'Apache-2.0';
  if (/Permission is hereby granted, free of charge/i.test(text) || /^MIT License\b/im.test(text)) return 'MIT';
  if (/3\.\s*Neither the name/i.test(text)) return 'BSD-3-Clause';
  if (/Redistribution and use in source and binary forms/i.test(text)) return 'BSD-2-Clause';
  if (/Mozilla Public License\s+Version 2\.0/i.test(text)) return 'MPL-2.0';
  if (/ISC License/i.test(text)) return 'ISC';
  return undefined;
}

const unquote = (value: string) => value.trim().replace(/^["']|["']$/g, '');

/** The small YAML subset of SKILL.md frontmatter these collections use: scalars, `|` blocks and one nested map. */
export function parseFrontmatter(text: string): Record<string, string | Record<string, string>> {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (!head) return {};
  const lines = head.split(/\r?\n/);
  const out: Record<string, string | Record<string, string>> = {};
  for (let i = 0; i < lines.length; ) {
    const m = /^([A-Za-z0-9_.-]+):(?:\s*(.*))?$/.exec(lines[i]!);
    if (!m) {
      i++;
      continue;
    }
    const key = m[1]!;
    const raw = (m[2] ?? '').trim();
    if (raw === '|' || raw === '>') {
      const block: string[] = [];
      i++;
      while (i < lines.length && (/^\s+/.test(lines[i]!) || !lines[i]!.trim())) {
        if (lines[i]!.trim()) block.push(lines[i]!.trim());
        i++;
      }
      out[key] = block.join(' ').replace(/\s+/g, ' ').trim();
      continue;
    }
    if (raw === '') {
      const nested: Record<string, string> = {};
      i++;
      while (i < lines.length && (/^\s+/.test(lines[i]!) || !lines[i]!.trim())) {
        const sub = /^\s+([A-Za-z0-9_.-]+):\s*(.*)$/.exec(lines[i]!);
        if (sub) nested[sub[1]!] = unquote(sub[2] ?? '');
        i++;
      }
      out[key] = nested;
      continue;
    }
    out[key] = unquote(raw);
    i++;
  }
  return out;
}

const rawUrl = (repo: string, path: string) => `https://raw.githubusercontent.com/${repo}/HEAD/${path.split('/').map(encodeURIComponent).join('/')}`;
const list = (value: unknown) => (Array.isArray(value) ? value.slice(0, 10).map((v) => clean(v, 60)).filter(Boolean) as string[] : undefined);

/**
 * Reads items from a GitHub repository whose folders pair a metadata file (JSON manifest or Markdown
 * frontmatter) with an optional LICENSE file. `source.parts` picks the files and their item kinds.
 */
export async function fetchGitHubCollection(ctx: Context, source: Source): Promise<ItemRecord[]> {
  const treeUrl = source.list ?? (source.repo ? `https://api.github.com/repos/${source.repo}/git/trees/HEAD?recursive=1` : undefined);
  const repo = treeUrl ? TREE.exec(treeUrl)?.[1] : undefined;
  if (!repo || !source.parts?.length) return [];
  const headers: Record<string, string> = { accept: 'application/vnd.github+json' };
  if (ctx.githubToken) headers.authorization = `Bearer ${ctx.githubToken}`;
  const tree = await getJson<{ tree?: { path: string; type: string }[] }>(ctx, treeUrl!, { headers, robots: false, maxBytes: 40_000_000 });
  const paths = (tree.tree ?? []).filter((e) => e.type === 'blob').map((e) => e.path);
  const licenseFiles = new Map<string, string>();
  for (const path of paths) {
    const parts = path.split('/');
    if (parts.length === 1 && LICENSE_FILE.test(parts[0]!)) licenseFiles.set('', path);
    else if (parts.length === 3 && LICENSE_FILE.test(parts[2]!)) licenseFiles.set(`${parts[0]}/${parts[1]}`, path);
  }
  const licenses = new Map<string, Promise<string | undefined>>();
  const licenseOf = (folder: string, fallback: string | undefined) => {
    const file = licenseFiles.get(folder);
    if (!file) return Promise.resolve(fallback);
    let promise = licenses.get(file);
    if (!promise) {
      promise = ctx.fetch(rawUrl(repo, file), { maxBytes: 2_000_000 }).then((r) => licenceOf(r.body) ?? fallback, () => fallback);
      licenses.set(file, promise);
    }
    return promise;
  };

  const out: ItemRecord[] = [];
  const seen = new Set<string>();
  const add = (item: ItemRecord) => {
    let id = item.id;
    for (let n = 2; seen.has(id); n++) id = `${item.id}-${n}`;
    seen.add(id);
    item.id = id;
    // safeLink is not needed for fixed GitHub URLs, but keeps the invariant that only http(s) links are stored.
    for (const k of ['page', 'docs', 'repo'] as const) {
      const link = item.links[k];
      if (link && !safeLink(link)) delete item.links[k];
    }
    out.push(item);
  };
  for (const part of source.parts) {
    const re = new RegExp(part.match);
    const files = paths.filter((p) => re.test(p)).sort();
    if (part.itemsKey) {
      for (const path of files) {
        const url = rawUrl(repo, path);
        const data = JSON.parse((await ctx.fetch(url, { maxBytes: 4_000_000 })).body) as Record<string, unknown>;
        const entries = data[part.itemsKey];
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
        const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
        const licence = await licenseOf(folder, part.licence ?? source.licence);
        const base = part.filesBase ?? folder;
        for (const [key, raw] of Object.entries(entries as Record<string, unknown>)) {
          const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
          const kind = part.keyKinds?.[key] ?? part.kind;
          const name = clean(value.name, 200);
          const listed = Array.isArray(value.files) ? value.files.filter((f): f is string => typeof f === 'string' && Boolean(f.trim())) : [];
          const first = listed[0]?.replace(/^\/+/, '');
          const filePath = first ? [base, first].filter(Boolean).join('/') : path;
          const fileDir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : '';
          const install = part.install?.replace(/\{name\}/g, encodeURIComponent(key));
          add(compact({
            id: `${source.id}/${slug(key)}`,
            name: name && name.toLowerCase() !== key.toLowerCase() ? name : titleCase(key),
            description: clean(value.description, 300),
            kind,
            source: source.id,
            category: clean(value.category, 200),
            tags: list(value.tags),
            frameworks: source.frameworks?.map((f) => ({ ...f, via: 'catalog' as const })),
            links: compact({
              page: `https://github.com/${repo}/tree/HEAD/${fileDir.split('/').map(encodeURIComponent).join('/')}`,
              docs: `https://github.com/${repo}/blob/HEAD/${filePath.split('/').map(encodeURIComponent).join('/')}`,
              repo: `https://github.com/${repo}`,
              install: install && !/["'`$;&|<>=]/.test(install) ? install : undefined,
            }),
            licence,
            price: source.price === 'free' ? 'free' : undefined,
            provenanceUrl: url,
          } as ItemRecord));
        }
      }
      continue;
    }
    const results = await Promise.all(files.map(async (path) => {
      const m = re.exec(path)!;
      const key = slug(m[1] ?? path.split('/').at(-2) ?? path);
      if (!key) return undefined;
      const folder = path.slice(0, path.lastIndexOf('/'));
      const url = rawUrl(repo, path);
      const text = (await ctx.fetch(url, { maxBytes: 4_000_000 })).body;
      let name: string | undefined;
      let description: string | undefined;
      let category: string | undefined;
      let tags: string[] | undefined;
      if (part.meta === 'json') {
        const data = JSON.parse(text) as Record<string, unknown>;
        name = clean(data.name ?? data.title, 200);
        description = clean(data.description ?? data.summary, 300);
        category = clean(data.category, 200);
        tags = category ? [category] : undefined;
      } else {
        const fm = parseFrontmatter(text);
        const od = (typeof fm.od === 'object' && fm.od ? fm.od : {}) as Record<string, string>;
        name = clean(fm.name ?? fm.en_name, 200);
        description = clean(fm.description ?? fm.en_description, 300);
        category = clean(od.category ?? fm.category ?? od.mode, 200);
        tags = [od.mode, od.category].map((t) => clean(t, 100)).filter(Boolean) as string[];
      }
      const display = name && name.toLowerCase() !== key.toLowerCase() ? name : titleCase(key);
      const licence = await licenseOf(folder, part.licence ?? source.licence);
      return compact({
        key,
        item: {
          id: `${source.id}/${part.kind}/${key}`,
          name: display,
          description,
          kind: part.kind,
          source: source.id,
          category,
          tags,
          frameworks: source.frameworks?.map((f) => ({ ...f, via: 'catalog' as const })),
          links: compact({
            page: `https://github.com/${repo}/tree/HEAD/${folder.split('/').map(encodeURIComponent).join('/')}`,
            docs: `https://github.com/${repo}/blob/HEAD/${path.split('/').map(encodeURIComponent).join('/')}`,
            repo: `https://github.com/${repo}`,
          }),
          licence,
          price: source.price === 'free' ? 'free' : undefined,
          provenanceUrl: url,
        } as ItemRecord,
      });
    }));
    for (const r of results) if (r) add(r.item);
  }
  return out;
}
