import { describe, expect, it } from 'vitest';
import { components, fetchComponentList, fromRepoTree, links, matched, parseLlms, parseSitemap } from '../src/adapters/componentList.js';
import { bunnyFonts, fontById, fontsourceFonts, parseBunny, parseFontshare, parseGoogle } from '../src/adapters/fonts.js';
import { fetchLlmsComponents, parseLlmsComponents } from '../src/adapters/llmsComponents.js';
import { fetchGitHubCollection, licenceOf, parseFrontmatter } from '../src/adapters/githubCollection.js';
import { fetchMarkdownCatalog } from '../src/adapters/markdownCatalog.js';
import { fromGraphql, fromRest, lookupRepos, repoOf } from '../src/adapters/github.js';
import { parseIconify } from '../src/adapters/iconify.js';
import { fetchPackage } from '../src/adapters/npm.js';
import { parsePage } from '../src/adapters/page.js';
import { condense, fetchRegistry, matchSource, metaImages, parseDirectory, parseRegistry } from '../src/adapters/registry.js';
import { fontStyles } from '../src/styles.js';
import { sourceRecord } from '../src/adapters/source.js';
import { FetchError } from '../src/net/http.js';
import { invalid } from '../src/store.js';
import type { Source } from '../src/types.js';
import { context, fixture, json } from './helpers.js';

const source = (over: Partial<Source> = {}): Source => ({ id: 'kobalte', name: 'Kobalte', url: 'https://kobalte.dev', kind: 'library', group: 'headless', adapter: 'component-list', ...over });
const valid = (items: any[]) => {
  for (const { provenanceUrl, ...item } of items) {
    expect(invalid({ ...item, status: 'ok', fetchedAt: '2026-01-01T00:00:00.000Z', provenance: { adapter: 'x', job: 'y', url: provenanceUrl } })).toBeUndefined();
  }
};

describe('shadcn registries', () => {
  const registries = parseDirectory(json('registries.json'));

  it('reads the directory and drops entries without a usable template', () => {
    expect(registries.map((r) => r.name).sort()).toEqual(['@000h-cojeev', '@magicui']);
    expect(parseDirectory([{ name: '@x', url: 'http://127.0.0.1/{name}.json' }, { name: 'bad', url: 'https://a.dev/{name}' }])).toEqual([]);
  });

  it('matches a registry to the catalog source on the same site', () => {
    const magic = registries.find((r) => r.name === '@magicui')!;
    expect(matchSource(magic, [source({ id: 'magic-ui', url: 'https://magicui.design' }), source()])?.id).toBe('magic-ui');
    expect(matchSource(magic, [source()])).toBeUndefined();
    // A registry under a path of a site is not the site's own source.
    const oidc = { ...magic, name: '@oidc', homepage: 'https://ui.shadcn.com/oidc' };
    const shadcn = source({ id: 'shadcn-ui', url: 'https://ui.shadcn.com', adapter: 'shadcn-registry' });
    expect(matchSource(oidc, [shadcn])).toBeUndefined();
    expect(matchSource(oidc, [shadcn, source({ id: 'shadcn-oidc', url: 'https://ui.shadcn.com/oidc', adapter: 'page' })])?.id).toBe('shadcn-oidc');
  });

  it('turns index items into records with install command and no source code', async () => {
    const ctx = context({ 'https://magicui.design/r/registry.json': fixture('registry.json') });
    const items = await fetchRegistry(ctx, { id: '@magicui', namespace: '@magicui', template: 'https://magicui.design/r/{name}.json', source: { id: 'magic-ui', licence: 'MIT' } });
    const card = items.find((i) => i.id === '@magicui/magic-card')!;
    expect(card).toMatchObject({ kind: 'component', source: 'magic-ui', licence: 'MIT', attributes: { dependencies: ['motion'] } });
    expect(card.links).toEqual({ registryItem: 'https://magicui.design/r/magic-card.json', install: 'npx shadcn@latest add @magicui/magic-card' });
    expect(card.frameworks).toEqual([{ name: 'react', via: 'inferred' }]);
    expect(JSON.stringify(items)).not.toContain('"files"');
    valid(items);
  });

  it('skips demos, strips HTML and refuses a command made of shell syntax', () => {
    const items = parseRegistry(
      { items: [{ name: 'demo', type: 'registry:example' }, { name: 'x;rm -rf', type: 'registry:ui', description: '<img src=x onerror=1>Hi\u0007 there', dependencies: ['@kobalte/core'] }] },
      { id: '@a', namespace: '@a', template: 'https://a.dev/r/{name}.json', source: { id: 's' } },
      'https://a.dev/r/registry.json',
    );
    expect(items).toHaveLength(1);
    expect(items[0]!.description).toBe('Hi there');
    expect(items[0]!.links.install).toBeUndefined();
    expect(items[0]!.frameworks?.[0]?.name).toBe('solid');
  });

  it('lists icons as one set and leaves out mirrors of other registries', () => {
    const target = { id: '@i', namespace: '@i', template: 'https://i.dev/r/{name}.json', source: { id: 's' } };
    const parse = (items: object[]) => parseRegistry({ items }, target, 'https://i.dev/r/registry.json');
    const many = (description: (n: number) => string) => parse(Array.from({ length: 250 }, (_, n) => ({ name: `g${n}`, type: 'registry:ui', description: description(n) })));
    const mixed = condense([...many((n) => `Animated shape ${n} icon for Vue`), ...parse([{ name: 'picker', type: 'registry:ui', description: 'A picker' }])], target);
    expect(mixed.map((i) => i.id)).toEqual(['@i/picker', '@i/icons']);
    expect(mixed[1]).toMatchObject({ kind: 'icon-set', attributes: { total: 250 } });
    const whole = condense(many((n) => `drawing ${n}`), { ...target, description: '1,000 icons on one grid as React components' });
    expect(whole).toHaveLength(1);
    expect(condense(many((n) => `[other] thing ${n}`), target)).toEqual([]);
    expect(condense(many((n) => `A card number ${n}`), target)).toHaveLength(250);
    valid(mixed);
  });

  it('drops undescribed demos and preview links that do not load', async () => {
    const index = JSON.stringify({ items: [
      { name: 'card-demo', type: 'registry:page' },
      { name: 'card', type: 'registry:ui', description: 'card', meta: { image: '/good.png' } },
      { name: 'menu', type: 'registry:ui', meta: { image: '/gone.png' } },
    ] });
    const ctx = context({ 'https://a.dev/r/registry.json': index, 'https://a.dev/good.png': 'png' });
    ctx.fetch = ((inner) => async (url: string, o?: object) => { const r = await inner(url, o); return url.endsWith('.png') ? { ...r, contentType: 'image/png' } : r; })(ctx.fetch);
    const items = await fetchRegistry(ctx, { id: '@a', template: 'https://a.dev/r/{name}.json', source: { id: 's' } });
    expect(items.map((i) => i.name)).toEqual(['card', 'menu']);
    expect(items[0]!.description).toBeUndefined();
    expect(items[0]!.images).toEqual([{ url: 'https://a.dev/good.png', type: 'preview' }]);
    expect(items[1]!.images).toBeUndefined();
  });

  it('fails rather than returning nothing for a file that is not an index', () => {
    expect(() => parseRegistry({ error: 'no' }, { id: 'a', template: 'https://a.dev/{name}', source: { id: 's' } }, 'u')).toThrow(FetchError);
  });

  it('inherits styles from its registry and records the GitHub repository it was read from', async () => {
    const index = JSON.stringify({ items: [{ name: 'card', type: 'registry:ui', description: 'A chunky card' }] });
    const raw = 'https://raw.githubusercontent.com/acme/ui/HEAD/registry.json';
    const down = new FetchError('robots', 'robots.txt of ui.acme.dev disallows this path');
    const ctx = context({ 'https://ui.acme.dev/r/registry.json': down, 'https://ui.acme.dev/r/index.json': down, [raw]: index });
    const items = await fetchRegistry(ctx, {
      id: '@acme', namespace: '@acme', template: 'https://ui.acme.dev/r/{name}.json', homepage: 'https://ui.acme.dev',
      repo: 'acme/ui', licence: 'MIT', styles: ['pixel'], source: { id: 's' },
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: '@acme/card', styles: ['pixel'], licence: 'MIT',
      attributes: { registryRepo: 'acme/ui' },
      links: { install: 'npx shadcn@latest add acme/ui/card', registryItem: raw, repo: 'https://github.com/acme/ui' },
      provenanceUrl: raw,
    });
    // The site was not asked again after it refused, and the author's repository is another host.
    expect((ctx.fetch as any).asked).not.toContain('https://ui.acme.dev/r/card.json');
    expect((ctx.fetch as any).asked).toContain(raw);
    valid(items);
  });

  it('reads one file per item from a registry/ folder through the GitHub API', async () => {
    const tree = 'https://api.github.com/repos/acme/ui/git/trees/HEAD?recursive=1';
    const raw = 'https://raw.githubusercontent.com/acme/ui/HEAD/registry/card/registry.json';
    const ctx = context({
      [tree]: JSON.stringify({ tree: [{ path: 'registry/card/registry.json', type: 'blob' }, { path: 'registry/card/package.json', type: 'blob' }] }),
      [raw]: JSON.stringify({ name: 'card', type: 'registry:ui', description: 'A card item' }),
    });
    const items = await fetchRegistry(ctx, { id: '@acme', namespace: '@acme', template: 'https://ui.acme.dev/r/{name}.json', repo: 'acme/ui', licence: 'MIT', source: { id: 's' } });
    expect(items.map((i) => i.id)).toEqual(['@acme/card']);
    expect(items[0]).toMatchObject({
      licence: 'MIT', description: 'A card item',
      links: { registryItem: raw, install: 'npx shadcn@latest add ' + raw },
      provenanceUrl: 'https://github.com/acme/ui/tree/HEAD',
    });
    valid(items);
  });

  it('reads a root registry.json that lists its items with include', async () => {
    const raw = 'https://raw.githubusercontent.com/acme/ui/HEAD/registry.json';
    const part = 'https://raw.githubusercontent.com/acme/ui/HEAD/packages/table/registry.json';
    const ctx = context({
      [raw]: JSON.stringify({ name: 'acme', include: ['packages/table/registry.json'] }),
      [part]: JSON.stringify({ items: [{ name: 'data-table', type: 'registry:block', description: 'A sortable data table' }] }),
    });
    const items = await fetchRegistry(ctx, { id: '@acme', namespace: '@acme', template: 'https://ui.acme.dev/r/{name}.json', repo: 'acme/ui', source: { id: 's' } });
    expect(items.map((i) => [i.id, i.kind])).toEqual([['@acme/data-table', 'block']]);
    expect(items[0]!.links.install).toBe('npx shadcn@latest add acme/ui/data-table');
  });

  it('falls back to a root registry.json when the site has no index', async () => {
    const raw = 'https://raw.githubusercontent.com/acme/ui/HEAD/registry.json';
    const ctx = context({ [raw]: JSON.stringify({ items: [{ name: 'tabs', type: 'registry:ui', description: 'Tabs' }] }) });
    const items = await fetchRegistry(ctx, { id: '@acme', namespace: '@acme', template: 'https://ui.acme.dev/r/{name}.json', repo: 'acme/ui', source: { id: 's' } });
    expect(items.map((i) => i.name)).toEqual(['tabs']);
    expect(items[0]!.licence).toBeUndefined();
    expect(items[0]!.links.install).toBe('npx shadcn@latest add acme/ui/tabs');
  });
});

describe('fonts', () => {
  it('Google Fonts: weights, styles, subsets, Vietnamese', () => {
    const fonts = parseGoogle(json('google-fonts.json'));
    const inter = fonts.find((f) => f.id === 'google-fonts/inter')!;
    expect(inter.attributes).toMatchObject({ vietnamese: true, variable: true });
    expect(inter.attributes!.styles).toEqual(['normal', 'italic']);
    expect(fonts.find((f) => f.name === 'Figtree')!.attributes!.vietnamese).toBe(false);
    expect(inter.links.page).toBe('https://fonts.google.com/specimen/Inter');
    valid(fonts);
  });

  it('Fontsource: licence and variable axes', async () => {
    const fonts = await fontsourceFonts(context({ 'https://api.fontsource.org/v1/fonts': fixture('fontsource.json'), 'https://api.fontsource.org/v1/variable': fixture('fontsource-variable.json') }));
    const inter = fonts.find((f) => f.id === 'fontsource/inter')!;
    expect(inter.licence).toBe('OFL-1.1');
    expect(inter.attributes).toMatchObject({ vietnamese: true, axes: [{ tag: 'wght', min: 100, max: 900, default: 400 }] });
    expect(inter.links.install).toBe('npm install @fontsource-variable/inter');
    valid(fonts);
  });

  it('styles of a font family from its category and the checked pixel names', () => {
    expect(fontStyles('VT323', 'Monospace')).toEqual(['pixel', 'monospace']);
    expect(fontStyles('Handjet', 'Display')).toEqual(['pixel', 'display']);
    expect(fontStyles('Tiny5', 'Sans Serif')).toEqual(['pixel']);
    expect(fontStyles('Caveat', 'Handwriting')).toEqual(['handwriting']);
    expect(fontStyles('Inter', 'Sans Serif')).toEqual([]);
  });

  it('Fontshare: keeps the correction for families that claim Vietnamese without the glyphs', () => {
    const fonts = parseFontshare(json('fontshare.json').fonts);
    const satoshi = fonts.find((f) => f.id === 'fontshare/satoshi')!;
    expect(String(json('fontshare.json').fonts.find((f: any) => f.slug === 'satoshi').languages)).toContain('Vietnamese');
    expect(satoshi.attributes!.vietnamese).toBe(false);
    expect(satoshi.attributes!.vietnameseNote).toContain('lack 92');
    expect(satoshi.licence).toBe('ITF Free Font License');
    expect((satoshi.attributes!.weights as number[]).every((w) => w >= 100 && w % 50 === 0)).toBe(true);
    valid(fonts);
  });

  it('finds one family by name', async () => {
    const ctx = context({ 'https://fonts.google.com/metadata/fonts': fixture('google-fonts.json') });
    expect((await fontById(ctx, 'google', 'Be Vietnam Pro'))?.id).toBe('google-fonts/be-vietnam-pro');
  });
});

describe('icons, npm, GitHub, pages', () => {
  it('Iconify: one record per set, with sample image links', () => {
    const sets = parseIconify(json('iconify.json'));
    const lucide = sets.find((s) => s.id === 'iconify/lucide')!;
    expect(lucide).toMatchObject({ kind: 'icon-set', licence: 'ISC' });
    expect(lucide.images![0]!.url).toMatch(/^https:\/\/api\.iconify\.design\/lucide\/[a-z0-9-]+\.svg$/);
    valid(sets);
  });

  it('npm: frameworks and ranges from peer dependencies', async () => {
    const pkg = await fetchPackage(context({ 'https://registry.npmjs.org/virtua/latest': fixture('npm.json') }), 'virtua');
    expect(pkg.version).toBeTruthy();
    expect(pkg.frameworks!.map((f) => f.name)).toEqual(expect.arrayContaining(['react', 'vue', 'svelte', 'solid']));
    expect(pkg.frameworks!.find((f) => f.name === 'solid')!.range).toBe(pkg.peerDependencies!['solid-js']);
    await expect(fetchPackage(context({}), '../../etc')).rejects.toThrow('invalid package name');
  });

  it('GitHub: same fields from GraphQL and REST, and one query for many repositories', async () => {
    const data = json('github-graphql.json').data.r0;
    const a = fromGraphql(data);
    const b = fromRest(json('github-rest.json'));
    expect([a.fullName, a.licence, a.archived]).toEqual([b.fullName, b.licence, b.archived]);
    expect(a.stars).toBeGreaterThan(0);
    const ctx = context({ 'https://api.github.com/graphql': JSON.stringify({ data: { r0: data, r1: null } }) }, { githubToken: 't' });
    const found = await lookupRepos(ctx, ['kobaltedev/kobalte', 'a/gone', 'not a repo']);
    expect(found.get('kobaltedev/kobalte')).toMatchObject({ fullName: 'kobaltedev/kobalte' });
    expect(found.get('a/gone')).toBeInstanceOf(FetchError);
    expect((ctx.fetch as any).asked).toHaveLength(1);
  });

  it('GitHub without a token: stops asking once the limit is hit', async () => {
    const ctx = context({ 'https://api.github.com/repos/a/b': new FetchError('blocked', 'HTTP 403', 403) });
    const found = await lookupRepos(ctx, ['a/b', 'c/d']);
    expect((found.get('c/d') as FetchError).message).toContain('without a token');
    expect((ctx.fetch as any).asked).toHaveLength(1);
  });

  it('reads the repository out of package.json spellings', () => {
    expect(repoOf('git+https://github.com/kobaltedev/kobalte.git')).toBe('kobaltedev/kobalte');
    expect(repoOf('github:a/b')).toBe('a/b');
    expect(repoOf('https://gitlab.com/a/b')).toBeUndefined();
  });

  it('pages: title, description and og:image made absolute; private image links dropped', () => {
    const meta = parsePage(fixture('page.html'), 'https://kobalte.dev/');
    expect(meta.title).toBeTruthy();
    expect(meta.description).toContain('SolidJS');
    expect(parsePage('<meta property="og:image" content="/a.png">', 'https://x.dev/y/').image).toBe('https://x.dev/a.png');
    expect(parsePage('<meta property="og:image" content="http://192.168.0.1/a.png">', 'https://x.dev/').image).toBeUndefined();
  });
});

describe('component lists', () => {
  it('llms.txt: one record per component page, not changelogs', () => {
    const items = components(parseLlms(fixture('llms.txt'), 'https://kobalte.dev/llms.txt'), source(), 'https://kobalte.dev/llms.txt');
    expect(items.map((i) => i.id)).toContain('kobalte/accordion');
    expect(items.every((i) => !i.id.includes('changelog'))).toBe(true);
    valid(items);
  });

  it('falls back to the sitemap', async () => {
    const ctx = context({ 'https://zagjs.com/sitemap.xml': '<?xml version="1.0"?>' + fixture('sitemap.xml') });
    const items = await fetchComponentList(ctx, source({ id: 'zag', url: 'https://zagjs.com' }));
    expect(items.map((i) => i.id)).toContain('zag/accordion');
    expect(parseSitemap(fixture('sitemap.xml')).length).toBeGreaterThan(items.length);
  });

  it('reads Mantine and per-component llms links', () => {
    const items = components(parseLlms('- [Button](/llms/core-button.md)\n- [Dialog](/docs/components/dialog/llms.txt)', 'https://kobalte.dev/llms.txt'), source(), 'https://kobalte.dev/llms.txt');
    expect(items.map((i) => i.id)).toEqual(['kobalte/button', 'kobalte/dialog']);
  });

  it('reads a GitHub collection of metadata files with per-folder licences and kinds', async () => {
    const repo = 'acme/design';
    const tree = `https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`;
    const raw = (path: string) => `https://raw.githubusercontent.com/${repo}/HEAD/${path}`;
    const files: Record<string, string> = {
      'design-systems/minimal/manifest.json': JSON.stringify({ name: 'Minimal', description: 'A minimal package.', category: 'Modern & Minimal' }),
      'skills/animate/SKILL.md': '---\nname: animate\ndescription: |\n  Implement purposeful interface animations.\n  Use on existing components.\nod:\n  mode: utility\n  category: animation-motion\n---\n\n# Animate\n',
      'skills/animate/LICENSE': 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n',
      'skills/frontend-design/SKILL.md': '---\nname: frontend-design\ndescription: Create distinctive interfaces.\n---\n',
      'skills/frontend-design/LICENSE.txt': 'Apache License\nVersion 2.0, January 2004\nhttp://www.apache.org/licenses/LICENSE-2.0\n',
      'design-templates/aster-atelier/SKILL.md': '---\nname: aster-atelier\ndescription: A creative studio website.\nod:\n  mode: prototype\n---\n',
      'design-templates/aster-atelier/LICENSE': 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n',
      'design-templates/dashboard/SKILL.md': '---\nname: dashboard\ndescription: An admin dashboard.\n---\n',
    };
    const table: Record<string, string> = { [tree]: JSON.stringify({ tree: Object.keys(files).map((path) => ({ path, type: 'blob' })) }) };
    for (const [path, body] of Object.entries(files)) table[raw(path)] = body;
    const ctx = context(table);
    const items = await fetchGitHubCollection(ctx, source({
      id: 'od', url: 'https://github.com/acme/design', adapter: 'github-collection', licence: 'Apache-2.0', price: 'free',
      list: tree,
      parts: [
        { match: '^design-systems/(minimal)/manifest\\.json$', meta: 'json', kind: 'theme' },
        { match: '^skills/(animate|frontend-design)/SKILL\\.md$', meta: 'frontmatter', kind: 'skill' },
        { match: '^design-templates/(aster-atelier|dashboard)/SKILL\\.md$', meta: 'frontmatter', kind: 'template' },
      ],
    }));
    expect(items.map((i) => [i.id, i.kind, i.name, i.licence, i.category])).toEqual([
      ['od/theme/minimal', 'theme', 'Minimal', 'Apache-2.0', 'Modern & Minimal'],
      ['od/skill/animate', 'skill', 'Animate', 'MIT', 'animation-motion'],
      ['od/skill/frontend-design', 'skill', 'Frontend Design', 'Apache-2.0', undefined],
      ['od/template/aster-atelier', 'template', 'Aster Atelier', 'MIT', 'prototype'],
      ['od/template/dashboard', 'template', 'Dashboard', 'Apache-2.0', undefined],
    ]);
    expect(items[0]).toMatchObject({
      description: 'A minimal package.', price: 'free',
      links: { page: 'https://github.com/acme/design/tree/HEAD/design-systems/minimal', docs: 'https://github.com/acme/design/blob/HEAD/design-systems/minimal/manifest.json', repo: 'https://github.com/acme/design' },
      provenanceUrl: raw('design-systems/minimal/manifest.json'),
    });
    expect(items[1]!.description).toBe('Implement purposeful interface animations. Use on existing components.');
    valid(items);
    expect(parseFrontmatter('---\nname: x\ndescription: |\n  Two\n  lines\nod:\n  mode: utility\n  category: animation-motion\n---\n')).toMatchObject({ name: 'x', description: 'Two lines', od: { mode: 'utility', category: 'animation-motion' } });
    expect(licenceOf('Apache License\nVersion 2.0')).toBe('Apache-2.0');
    expect(licenceOf('MIT License')).toBe('MIT');
  });

  it('reads a single JSON manifest with an items map, install command and kinds by key', async () => {
    const repo = 'acme/tahoe';
    const tree = `https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`;
    const raw = (path: string) => `https://raw.githubusercontent.com/${repo}/HEAD/${path}`;
    const manifest = JSON.stringify({ items: {
      button: { component: true, description: 'A native button.', files: ['ui/button.tsx'] },
      theme: { description: 'The tokens and base styles.', files: ['tokens.css'] },
      core: { description: 'Shared contexts and springs.', files: ['lib/springs.ts'] },
    } });
    const table: Record<string, string> = {
      [tree]: JSON.stringify({ tree: ['system.json', 'LICENSE', 'source/ui/button.tsx'].map((path) => ({ path, type: 'blob' })) }),
      [raw('system.json')]: manifest,
      [raw('LICENSE')]: 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n',
    };
    const items = await fetchGitHubCollection(context(table), source({
      id: 'acme', url: 'https://github.com/acme/tahoe', adapter: 'github-collection', licence: 'Apache-2.0', price: 'free',
      list: tree,
      parts: [{ match: '^system\\.json$', meta: 'json', itemsKey: 'items', kind: 'component', keyKinds: { theme: 'theme', core: 'util' }, install: 'npx acme add {name}', filesBase: 'source' }],
    }));
    expect(items.map((i) => [i.id, i.kind, i.name, i.licence, i.description])).toEqual([
      ['acme/button', 'component', 'Button', 'MIT', 'A native button.'],
      ['acme/theme', 'theme', 'Theme', 'MIT', 'The tokens and base styles.'],
      ['acme/core', 'util', 'Core', 'MIT', 'Shared contexts and springs.'],
    ]);
    expect(items[0]).toMatchObject({
      price: 'free',
      links: {
        page: 'https://github.com/acme/tahoe/tree/HEAD/source/ui',
        docs: 'https://github.com/acme/tahoe/blob/HEAD/source/ui/button.tsx',
        repo: 'https://github.com/acme/tahoe',
        install: 'npx acme add button',
      },
      provenanceUrl: raw('system.json'),
    });
    valid(items);
  });

  it('reads a Markdown catalog by section with links, price and install command', async () => {
    const url = 'https://raw.githubusercontent.com/acme/ui/HEAD/catalog.md';
    const text = [
      '# Catalog',
      '',
      '## Free components',
      '',
      '### Direction Provider',
      '',
      'Locale and layout direction for RTL and LTR regions.',
      '',
      '- Docs: https://ui.acme.dev/rtl#direction-provider',
      '- Install: `npx acme add direction`',
      '- Registry JSON: https://ui.acme.dev/r/direction.json',
      '',
      'Usage:',
      '',
      '```tsx',
      '### not an item',
      '- Install: `rm -rf /`',
      '```',
      '',
      '### Modal',
      '',
      'Dialog over a dimmed page.',
      '',
      '- Docs: https://ui.acme.dev/components/modal',
      '- Install: `npx acme add modal; rm`',
      '',
      '## Pro components',
      '',
      '### Web Search',
      '',
      'Paid.',
      '',
    ].join('\n');
    const s = source({
      id: 'acme', url: 'https://github.com/acme/ui', adapter: 'markdown-catalog', repo: 'acme/ui', licence: 'MIT', price: 'freemium',
      list: url, sections: [{ match: '^Free components$', kind: 'component', price: 'free' }],
    });
    const items = await fetchMarkdownCatalog(context({ [url]: text }), s);
    expect(items.map((i) => [i.id, i.name, i.kind, i.price, i.licence])).toEqual([
      ['acme/direction', 'Direction Provider', 'component', 'free', 'MIT'],
      ['acme/modal', 'Modal', 'component', 'free', 'MIT'],
    ]);
    expect(items[0]).toMatchObject({
      description: 'Locale and layout direction for RTL and LTR regions.',
      links: {
        page: 'https://ui.acme.dev/rtl#direction-provider',
        docs: 'https://ui.acme.dev/rtl#direction-provider',
        repo: 'https://github.com/acme/ui',
        install: 'npx acme add direction',
        registryItem: 'https://ui.acme.dev/r/direction.json',
      },
      provenanceUrl: url,
    });
    expect(items[1]!.links.install).toBeUndefined();
    valid(items);
  });

  it('falls back to the documentation folder of the repository', async () => {
    const paths = ['apps/docs/content/components/DatePicker.mdx', 'docs/components/tabs/index.md', 'docs/components/menu.md', 'docs/zh-CN/components/x.md', 'src/components/button.tsx'];
    expect(fromRepoTree(paths, source(), 'a/b').map((i) => i.name)).toEqual(['Date Picker', 'Tabs', 'Menu']);
    const ctx = context({ 'https://api.github.com/repos/a/b/git/trees/HEAD?recursive=1': JSON.stringify({ tree: paths.map((path) => ({ path, type: 'blob' })) }) });
    const items = await fetchComponentList(ctx, source({ url: 'https://github.com/a/b', repo: 'a/b' }));
    expect(items).toHaveLength(3);
    valid(items);
  });

  it('takes the links of a configured page that match, with pictures a video sitemap states', () => {
    const xml = '<urlset><url><loc>https://c.dev/@ann/components/date-picker</loc><video:video><video:title>Date</video:title><video:thumbnail_loc>https://cdn.c.dev/p.jpg</video:thumbnail_loc></video:video></url><url><loc>https://c.dev/@ann/components/tabs</loc></url><url><loc>https://c.dev/about</loc></url></urlset>';
    const s = source({ id: 'c', url: 'https://c.dev', match: '^https://c\\.dev/@([^/]+)/components/([^/]+)$', image: 'https://c.dev/og/{1}/{2}' });
    const items = matched(links(xml, 'https://c.dev/sitemap.xml'), s, 'https://c.dev/sitemap.xml');
    expect(items.map((i) => [i.id, i.name, i.images![0]!.url])).toEqual([
      ['c/ann/date-picker', 'Date', 'https://cdn.c.dev/p.jpg'],
      ['c/ann/tabs', 'Tabs', 'https://c.dev/og/ann/tabs'],
    ]);
    valid(items);
    const anchors = matched(links('<a href=#button>Button</a><a href="#intro">Intro</a>', 'https://c.dev/x'), source({ id: 'c', match: '#([a-z]+)$', skip: 'intro' }), 'https://c.dev/x');
    expect(anchors.map((i) => i.name)).toEqual(['Button']);
  });

  it('reads a paginated Markdown index with descriptions on the next line and page twins', async () => {
    const page1 = '726 records match. Page 1 of 2.\n\n- [Card press](https://a.dev/patterns/card-press.md) · category press\n  Nudge the card in half a pixel.\n';
    const page2 = '- [Tabs switch](https://a.dev/patterns/tabs-switch.md) · category tabs\n  SLide the indicator over 200 ms.\n';
    const ctx = context({ 'https://a.dev/gallery.md': page1, 'https://a.dev/gallery.md?page=2': page2 });
    const s = source({ id: 'm', url: 'https://a.dev', adapter: 'component-list', list: 'https://a.dev/gallery.md', match: '^https://a\\.dev/patterns/([^/]+)\\.md$' });
    const items = await fetchComponentList(ctx, s);
    expect(items.map((i) => [i.id, i.name, i.description])).toEqual([
      ['m/card-press', 'Card press', 'Nudge the card in half a pixel.'],
      ['m/tabs-switch', 'Tabs switch', 'SLide the indicator over 200 ms.'],
    ]);
    expect(items[0]!.links).toEqual({ page: 'https://a.dev/patterns/card-press', docs: 'https://a.dev/patterns/card-press.md' });
    valid(items);
  });

  it('matches the file names of a repository', async () => {
    const list = 'https://api.github.com/repos/a/b/git/trees/HEAD?recursive=1';
    const ctx = context({ [list]: JSON.stringify({ tree: ['src/DatePicker/index.ts', 'src/Tabs/index.ts', 'README.md'].map((path) => ({ path, type: 'blob' })) }) });
    const items = await fetchComponentList(ctx, source({ list, match: '/src/([^/]+)/index\\.ts$' }));
    expect(items.map((i) => [i.id, i.links.repo])).toEqual([['kobalte/date-picker', 'https://github.com/a/b'], ['kobalte/tabs', 'https://github.com/a/b']]);
    valid(items);
  });

  it('leaves out the names a source skips', () => {
    const entries = parseLlms('- [Button](/docs/components/button)\n- [c 1](/docs/components/c-button-1)', 'https://kobalte.dev/llms.txt');
    expect(components(entries, source({ skip: 'c-.+-\\d+' }), 'https://kobalte.dev/llms.txt').map((i) => i.id)).toEqual(['kobalte/button']);
  });

  it('reads picture links from preview-like keys only', () => {
    expect(metaImages({ meta: { previews: { light: '/a.png', docs: '/d' }, logoUrl: '/no.png' } }, 'https://x.dev/r/registry.json')).toEqual([{ url: 'https://x.dev/a.png', type: 'preview' }]);
    expect(metaImages({ meta: { author: 'x' } }, 'https://x.dev/')).toBeUndefined();
  });

  it('gives nothing for a site without a list, but says when it was refused', async () => {
    expect(await fetchComponentList(context({}), source())).toEqual([]);
    const blocked = context({ 'https://kobalte.dev/llms.txt': new FetchError('blocked', 'HTTP 403', 403) });
    await expect(fetchComponentList(blocked, source())).rejects.toThrow('403');
  });
});

describe('source records', () => {
  const noRepo = async () => undefined;

  it('combines page, npm and repository, and takes the repository from the package', async () => {
    const ctx = context({ 'https://kobalte.dev': fixture('page.html'), 'https://registry.npmjs.org/virtua/latest': fixture('npm.json') });
    const repos: string[] = [];
    const record = await sourceRecord(ctx, source({ npm: ['virtua'], note: 'Ghi chú', styles: ['minimal', 'dense'] }), async (r) => (repos.push(r), fromRest(json('github-rest.json'))));
    expect(repos).toEqual(['inokawa/virtua']);
    expect(record).toMatchObject({ status: 'ok', styles: ['minimal', 'dense'], links: { install: 'npm install virtua' } });
    expect(record.attributes!.stars).toBeGreaterThan(0);
    expect(invalid(record)).toBeUndefined();
  });

  it('a source that cannot be read stays, with the reason and nothing made up', async () => {
    const ctx = context({ 'https://kobalte.dev': new FetchError('blocked', 'HTTP 403 from kobalte.dev', 403) });
    const record = await sourceRecord(ctx, source(), noRepo);
    expect(record).toMatchObject({ status: 'blocked', statusReason: 'page: HTTP 403 from kobalte.dev' });
    expect(record.description).toBeUndefined();
    expect(record.images).toBeUndefined();
    expect((await sourceRecord(context({}), source({ url: undefined }), noRepo)).statusReason).toBe('no URL in the catalog');
  });
});

describe('other providers', () => {
  it('reads Bunny Fonts metadata from its public list', async () => {
    const ctx = context({ 'https://fonts.bunny.net/list': fixture('bunny-fonts.json') });
    const items = await bunnyFonts(ctx);
    expect(items.length).toBe(2);
    expect(items[0]).toMatchObject({ id: 'bunny-fonts/inter', kind: 'font', source: 'bunny-fonts', attributes: { weights: [400, 700], variable: true, vietnamese: true } });
    expect(items[1]).toMatchObject({ id: 'bunny-fonts/abeezee', attributes: { variable: false, vietnamese: false } });
  });

  it('keeps Bunny font records valid', () => {
    valid(parseBunny({ test: { variants: { latin: 1 }, styles: ['normal'], weights: [400], familyName: 'Test', category: 'sans-serif', isVariable: false } }));
  });

  it('reads components from a structured llms-components list', async () => {
    expect(parseLlmsComponents('## @scope/pkg Package\n### Thing component\nA thing for testing.\n- **Keywords:** x\n## @scope/pkg Package\n### Other component\n\nAnother one.\n').packages.map((p) => p.components.map((c) => c.name))).toEqual([['Thing'], ['Other']]);
    const ctx = context({ 'https://design.test/llms-components.txt': '## @scope/avatar Package\n### Avatar component\nAn avatar.\n### AvatarGroup component\nA group.\n' });
    const items = await fetchLlmsComponents(ctx, { id: 'design', name: 'Design', url: 'https://design.test', kind: 'library', group: 'design-system', adapter: 'llms-components', licence: 'MIT', price: 'free' });
    expect(items.map((i) => i.id)).toEqual(['design/avatar-avatar', 'design/avatar-avatar-group']);
    expect(items[0]).toMatchObject({ description: 'An avatar.', links: { page: 'https://design.test/components/avatar' } });
    valid(items);
  });
});

describe('llms link descriptions', () => {

  it('keeps descriptions after a parenthetical marker in llms.txt links', () => {
    const entries = parseLlms('- [Button](https://x.dev/component/button) (Free): A button.\n- [Card](https://x.dev/component/card) (Pro): A card.\n', 'https://x.dev/llms.txt');
    expect(entries.map((e) => e.description)).toEqual(['A button.', 'A card.']);
  });
});
