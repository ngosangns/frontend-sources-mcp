import { describe, expect, it } from 'vitest';
import { apply, lookUp, matchPages, readCache, writeCache, type PageCache } from '../src/enrich.js';
import { FetchError } from '../src/net/http.js';
import type { CatalogRecord } from '../src/types.js';
import { fakeFetch, tempDir } from './helpers.js';

const item = (name: string): CatalogRecord => ({
  id: `@r/${name}`, name, kind: 'component', source: 's', attributes: { registry: '@r' }, links: { registryItem: `https://r.dev/r/${name}.json` },
  status: 'ok', fetchedAt: '2026-01-01T00:00:00.000Z', provenance: { adapter: 'shadcn-registry', job: 'registry:@r' },
});
const registry: CatalogRecord = { ...item('x'), id: '@r', name: 'R', kind: 'registry', links: { page: 'https://r.dev' }, provenance: { adapter: 'registry-directory', job: 'items' } };
const html = (image: string) => `<!doctype html><head><meta property="og:image" content="${image}"></head>`;
const empty = (): PageCache => ({ pages: {}, images: {}, homes: {} });
const run = (records: CatalogRecord[], cache: PageCache, table: Record<string, string | Error>, deadline = Date.now() + 10_000) => {
  const fetch = fakeFetch(table);
  return lookUp(records, records, cache, { fetch, deadline }).then(() => fetch.asked);
};

describe('item pages and images', () => {
  it('matches items to pages by the directories that hold them', () => {
    const found = matchPages(['button', 'card', 'blog', 'data-table'], [
      'https://r.dev/blog', 'https://r.dev/docs/components/button', 'https://r.dev/fr/docs/components/card', 'https://r.dev/docs/components/card',
      'https://r.dev/docs/components/data-table/', 'https://other.dev/docs/components/blog',
    ], 'https://r.dev/');
    expect(Object.fromEntries(found)).toEqual({
      button: 'https://r.dev/docs/components/button', card: 'https://r.dev/docs/components/card', 'data-table': 'https://r.dev/docs/components/data-table/',
    });
  });

  const site = {
    'https://r.dev': html('https://r.dev/site.png'),
    'https://r.dev/sitemap.xml': '<?xml version="1.0"?><urlset><url><loc>https://r.dev/c/a</loc></url><url><loc>https://r.dev/c/b</loc></url><url><loc>https://r.dev/c/c</loc></url></urlset>',
    'https://r.dev/c/a': html('https://r.dev/a.png'),
    'https://r.dev/c/b': html('https://r.dev/site.png'),
    'https://r.dev/c/c': new FetchError('blocked', 'HTTP 429', 429),
  };

  it('puts the human page and the own picture on the item, never the site picture', async () => {
    const records = [registry, item('a'), item('b'), item('c'), item('d')];
    const cache = empty();
    await run(records, cache, site);
    const out = new Map(apply(records, cache).map((r) => [r.id, r]));
    expect(out.get('@r/a')).toMatchObject({ links: { page: 'https://r.dev/c/a', registryItem: 'https://r.dev/r/a.json' }, images: [{ url: 'https://r.dev/a.png', type: 'og' }] });
    expect(out.get('@r/b')!.images).toBeUndefined();
    expect(out.get('@r/d')!.links.page).toBeUndefined();
    expect(out.get('@r')!.images).toEqual([{ url: 'https://r.dev/site.png', type: 'og' }]);
    expect(apply([...out.values()], cache)).toEqual([...out.values()]);
  });

  it('asks again only about what it has no answer for, and survives a restart', async () => {
    const records = [registry, item('a'), item('b'), item('c')];
    const dir = tempDir();
    const cache = empty();
    await run(records, cache, site);
    writeCache(dir, cache);
    // The refused page was not remembered as "none".
    expect(await run(records, readCache(dir), site)).toEqual(['https://r.dev/c/c']);
    expect(await run(records, readCache(dir), site, 0)).toEqual([]);
  });

  it('stops asking a site whose pages share one picture', async () => {
    const names = Array.from({ length: 40 }, (_, n) => `n${n}`);
    const table: Record<string, string> = { 'https://r.dev/sitemap.xml': `<?xml version="1.0"?>${names.map((n) => `<url><loc>https://r.dev/c/${n}</loc></url>`).join('')}` };
    for (const n of names) table[`https://r.dev/c/${n}`] = html('https://r.dev/same.png');
    const cache = empty();
    const asked = await run([registry, ...names.map(item)], cache, table);
    expect(asked.filter((u) => u.includes('/c/')).length).toBeLessThan(16);
    expect(apply(names.map(item), cache).every((r) => !r.images && r.links.page)).toBe(true);
  });

  it('drops the links of a site whose sitemap lists pages that are not there', async () => {
    const names = Array.from({ length: 40 }, (_, n) => `n${n}`);
    const table = { 'https://r.dev/sitemap.xml': `<?xml version="1.0"?>${names.map((n) => `<url><loc>https://r.dev/c/${n}</loc></url>`).join('')}` };
    const cache = empty();
    const asked = await run([registry, ...names.map(item)], cache, table);
    expect(asked.filter((u) => u.includes('/c/')).length).toBeLessThan(16);
    expect(apply(names.map(item), cache).every((r) => !r.links.page)).toBe(true);
  });
});
