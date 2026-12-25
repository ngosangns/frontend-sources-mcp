import { safeLink } from '../net/url.js';
import { clean, compact } from '../text.js';
import { getJson, once, type ItemRecord } from './context.js';

export const ICONIFY_URL = 'https://api.iconify.design/collections';

export function parseIconify(data: Record<string, any>): ItemRecord[] {
  return Object.entries(data)
    .filter(([prefix]) => /^[a-z0-9-]+$/.test(prefix))
    .map(([prefix, s]): ItemRecord => compact({
      id: `iconify/${prefix}`,
      name: clean(s.name, 100) ?? prefix,
      kind: 'icon-set' as const,
      source: 'iconify',
      category: clean(s.category, 50),
      tags: (s.tags ?? []).map((t: unknown) => clean(t, 40)).filter(Boolean),
      attributes: compact({
        prefix,
        total: s.total,
        height: s.height,
        palette: s.palette,
        author: clean(s.author?.name, 100),
        authorUrl: safeLink(s.author?.url),
        version: clean(s.version, 30),
      }),
      images: (s.samples ?? []).slice(0, 3).filter((n: string) => /^[a-z0-9-]+$/.test(n)).map((n: string) => ({ url: `https://api.iconify.design/${prefix}/${n}.svg`, type: 'sample' as const })),
      links: compact({ page: `https://icon-sets.iconify.design/${prefix}/`, install: `npm install @iconify-json/${prefix}`, repo: safeLink(s.author?.url) }),
      licence: clean(s.license?.spdx ?? s.license?.title, 80),
      price: 'free' as const,
      provenanceUrl: ICONIFY_URL,
    }));
}

export const iconSets = once(async (ctx) => parseIconify(await getJson(ctx, ICONIFY_URL)));
