import { clean, compact, slug, titleCase } from '../text.js';
import type { Source } from '../types.js';
import type { Context, ItemRecord } from './context.js';

interface Block { name: string; description?: string }

/** A `## <package> Package` / `### <Name> component` document such as atlassian.design/llms-components.txt. */
export function parseLlmsComponents(text: string): { packages: { name: string; components: Block[] }[] } {
  const packages: { name: string; components: Block[] }[] = [];
  let current: { name: string; components: Block[] } | undefined;
  let component: Block | undefined;
  let inFence = false;
  const finish = () => {
    if (component) {
      component.description = clean(component.description, 300);
      current?.components.push(component);
    }
    component = undefined;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const pkg = /^##\s+(\S+)\s+Package\s*$/.exec(line);
    if (pkg) {
      finish();
      current = { name: pkg[1]!, components: [] };
      packages.push(current);
      continue;
    }
    if (/^##\s+/.test(line)) {
      finish();
      current = undefined;
      continue;
    }
    if (!current) continue;
    const heading = /^###\s+(.+?)\s+component\s*$/.exec(line);
    if (heading) {
      finish();
      component = { name: heading[1]! };
      continue;
    }
    if (/^###\s+/.test(line)) {
      finish();
      continue;
    }
    if (component && !component.description && line.trim() && !/^(#|-|\||>)/.test(line.trim())) component.description = line.trim();
  }
  finish();
  return { packages };
}

/** Components documented in a structured llms.txt; the page link is `<url>/components/<package>`. */
export async function fetchLlmsComponents(ctx: Context, source: Source): Promise<ItemRecord[]> {
  const url = source.list ?? (source.url ? `${source.url.replace(/\/$/, '')}/llms-components.txt` : undefined);
  if (!url) return [];
  const res = await ctx.fetch(url, { maxBytes: 10_000_000 });
  const base = source.url?.replace(/\/$/, '');
  const out: ItemRecord[] = [];
  const seen = new Set<string>();
  for (const pkg of parseLlmsComponents(res.body).packages) {
    const short = pkg.name.replace(/^@[^/]+\//, '');
    for (const c of pkg.components) {
      const kebab = c.name.replace(/([a-z0-9])([A-Z])/g, '$1-$2');
      const key = `${slug(short)}-${slug(kebab)}`;
      if (seen.has(key) || !slug(c.name)) continue;
      seen.add(key);
      out.push(compact({
        id: `${source.id}/${key}`,
        name: titleCase(c.name.replace(/([a-z0-9])([A-Z])/g, '$1-$2')),
        description: c.description,
        kind: 'component' as const,
        source: source.id,
        category: clean(short, 80),
        frameworks: source.frameworks?.map((f) => ({ ...f, via: 'catalog' as const })),
        links: compact({
          page: base ? `${base}/components/${short}` : undefined,
          repo: source.repo ? `https://github.com/${source.repo}` : undefined,
        }),
        licence: source.licence,
        price: source.price === 'free' ? 'free' : undefined,
        provenanceUrl: url,
      }));
    }
  }
  return out;
}
