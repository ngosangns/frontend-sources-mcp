import { FetchError } from '../net/http.js';
import { safeLink } from '../net/url.js';
import { clean, compact, slug } from '../text.js';
import type { CatalogSection, Source } from '../types.js';
import type { Context, ItemRecord } from './context.js';

interface ItemDraft {
  title: string;
  description?: string;
  docs?: string;
  install?: string;
  registryItem?: string;
}

const urlIn = (value: string) => /https?:\/\/[^\s)`>]+/.exec(value)?.[0];

/** A repository Markdown catalog: `##` sections, `###` items, one paragraph and a few `- Label: value` lines each. */
export function parseMarkdownCatalog(text: string, source: Source, listUrl: string): ItemRecord[] {
  if (!source.sections?.length) return [];
  const sections = source.sections.map((s: CatalogSection) => ({ ...s, re: new RegExp(s.match) }));
  const out: ItemRecord[] = [];
  let active: (typeof sections)[number] | undefined;
  let item: ItemDraft | undefined;

  const flush = () => {
    if (!item || !active) {
      item = undefined;
      return;
    }
    const title = clean(item.title, 200);
    if (!title) {
      item = undefined;
      return;
    }
    const key = slug(/\/r\/([^/]+)\.json$/.exec(item.registryItem ?? '')?.[1] ?? item.install?.replace(/^.*\badd\s+(\S+).*$/, '$1') ?? '') || slug(title);
    if (!key) {
      item = undefined;
      return;
    }
    const docs = item.docs;
    out.push(compact({
      id: `${source.id}/${key}`,
      name: title,
      description: clean(item.description, 300),
      kind: active.kind,
      source: source.id,
      frameworks: source.frameworks?.map((f) => ({ ...f, via: 'catalog' as const })),
      links: compact({
        page: docs ?? item.registryItem,
        docs,
        repo: source.repo ? `https://github.com/${source.repo}` : undefined,
        registryItem: item.registryItem,
        install: item.install && !/["'`$;&|<>=]/.test(item.install) ? item.install : undefined,
      }),
      licence: source.licence,
      price: active.price ?? (source.price === 'free' ? 'free' : undefined),
      provenanceUrl: listUrl,
    } as ItemRecord));
    item = undefined;
  };

  let inFence = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const section = /^##\s+(.+?)\s*$/.exec(line);
    if (section) {
      flush();
      const heading = clean(section[1], 120) ?? '';
      active = sections.find((s) => s.re.test(heading));
      continue;
    }
    const heading = /^###\s+(.+?)\s*$/.exec(line);
    if (heading) {
      flush();
      if (active) item = { title: heading[1]! };
      continue;
    }
    if (!item) continue;
    const bullet = /^[-*]\s+([A-Za-z ]+):\s*(.+?)\s*$/.exec(line);
    if (bullet) {
      const label = bullet[1]!.toLowerCase();
      const value = bullet[2]!;
      if (label === 'docs' || label === 'page') item.docs ??= safeLink(urlIn(value));
      else if (label === 'install') item.install ??= clean(/`([^`]+)`/.exec(value)?.[1] ?? value, 500);
      else if (label === 'registry json' || label === 'registry') item.registryItem ??= safeLink(urlIn(value));
      continue;
    }
    if (!line.trim() || /^-/.test(line) || /^usage:/i.test(line)) continue;
    if (!item.description) item.description = clean(line, 300);
  }
  flush();
  return out;
}

export async function fetchMarkdownCatalog(ctx: Context, source: Source): Promise<ItemRecord[]> {
  if (!source.list || !source.sections?.length) return [];
  const res = await ctx.fetch(source.list, { maxBytes: 10_000_000 });
  const items = parseMarkdownCatalog(res.body, source, res.url);
  if (!items.length) throw new FetchError('http', `no catalog items found at ${source.list}`);
  return items;
}
