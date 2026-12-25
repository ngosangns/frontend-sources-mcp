import { parse } from 'node-html-parser';
import { FetchError } from '../net/http.js';
import { safeLink } from '../net/url.js';
import { clean, compact } from '../text.js';
import type { Context } from './context.js';

export interface PageMeta { url: string; title?: string; description?: string; image?: string }

export function parsePage(html: string, url: string): PageMeta {
  const root = parse(html.slice(0, 1_500_000), { blockTextElements: { script: false, style: false, noscript: false } });
  const metas = new Map<string, string>();
  for (const m of root.querySelectorAll('meta')) {
    const key = (m.getAttribute('property') ?? m.getAttribute('name'))?.toLowerCase();
    const value = m.getAttribute('content');
    if (key && value && !metas.has(key)) metas.set(key, value);
  }
  const image = metas.get('og:image') ?? metas.get('og:image:url') ?? metas.get('twitter:image') ?? metas.get('twitter:image:src');
  return compact({
    url,
    title: clean(metas.get('og:title') ?? root.querySelector('title')?.text, 150),
    description: clean(metas.get('description') ?? metas.get('og:description') ?? metas.get('twitter:description'), 300),
    image: safeLink(image?.replace(/&amp;/g, '&'), url),
  });
}

export async function fetchPage(ctx: Context, url: string): Promise<PageMeta> {
  const res = await ctx.fetch(url, { headers: { accept: 'text/html,application/xhtml+xml' }, maxBytes: 8_000_000 });
  if (res.contentType && !/html|xml/i.test(res.contentType)) throw new FetchError('http', `not an HTML page (${res.contentType.split(';')[0]})`);
  return parsePage(res.body, res.url);
}
