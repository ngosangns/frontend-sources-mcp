// Property tests for URL permission (public http only, no private addresses), link safety,
// page matching and the parsers that turn untrusted feeds into records. Run with `npm run formal`.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parsePage } from '../src/adapters/page.js';
import { condense, parseDirectory, parseRegistry } from '../src/adapters/registry.js';
import { parseFontshare } from '../src/adapters/fonts.js';
import { parseLlms, parseSitemap, components, matched } from '../src/adapters/componentList.js';
import { parsePackage } from '../src/adapters/npm.js';
import { repoOf } from '../src/adapters/github.js';
import { parseIconify } from '../src/adapters/iconify.js';
import { matchPages } from '../src/enrich.js';
import { isPrivateAddress, publicUrl, safeLink } from '../src/net/url.js';
import type { Source } from '../src/types.js';

const tagPattern = /<[a-zA-Z!\/][^>]*>/;

describe('private address and public URL rules', () => {
  it('refuses every private IPv4/IPv6 form, including IPv4 embedded in IPv6', () => {
    const blocked = [
      '0.0.0.0', '10.0.0.1', '10.255.255.255', '100.64.0.1', '127.0.0.1', '127.255.255.255',
      '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.0.2.1', '192.168.0.1',
      '198.18.0.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '239.255.255.255',
      '::', '::1', '64:ff9b::7f00:1', '100::1', '2001:db8::1', 'fc00::1', 'fd12::1', 'fe80::1', 'ff02::1',
      '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:169.254.169.254',
      '::ffff:0:127.0.0.1', '::ffff:0:10.0.0.1', '2002:7f00:1::', '2002:0a00:1::',
      'not-an-ip', '', '127.0.0.1.1',
    ];
    for (const address of blocked) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    for (const address of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '172.15.255.255', '2606:4700:4700::1111', '2001:4860:4860::8888']) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });

  it('publicUrl accepts only public http(s) without credentials and rejects local/private forms', () => {
    const bad = [
      'file:///etc/passwd', 'ftp://example.com/x', 'javascript:alert(1)', 'data:text/html,x',
      'http://localhost/', 'http://localhost./', 'http://foo.localhost/', 'http://x.local/', 'http://x.internal/', 'http://x.lan/', 'http://x.home.arpa/',
      'http://127.0.0.1/', 'http://127.1/', 'http://0x7f.0.0.1/', 'http://0177.0.0.1/', 'http://2130706433/', 'http://0/',
      'http://10.0.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:0:127.0.0.1]/', 'http://[2002:7f00:1::]/', 'http://[fe80::1]/',
      'http://user:pass@example.com/', 'http://user@example.com/', 'http://intranet/', 'http:///', 'not a url',
    ];
    for (const value of bad) {
      expect(() => publicUrl(value), value).toThrow();
    }
    expect(publicUrl('https://ui.shadcn.com/r').href).toBe('https://ui.shadcn.com/r');
    expect(publicUrl('https://example.com./a').hostname).toBe('example.com.');
    expect(publicUrl('/rel/path', 'https://example.com/base').href).toBe('https://example.com/rel/path');
    expect(() => publicUrl('/rel', 'http://127.0.0.1/')).toThrow();
  });

  it('safeLink accepts only a bounded trimmed public URL and rejects everything else', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 40 }), fc.constantFrom(...['https://example.com/a', ' http://example.com/b ', 'javascript:alert(1)', 'http://127.0.0.1/x', 'x'.repeat(2001), '', '//example.com/x'])), (value) => {
        const out = safeLink(value);
        if (out === undefined) return;
        expect(out.length).toBeLessThanOrEqual(2000);
        expect(out).toBe(out.trim());
        expect(publicUrl(out).href).toBe(out);
        expect(safeLink(out)).toBe(out);
      }),
      { numRuns: 200 },
    );
    expect(safeLink(42)).toBeUndefined();
    expect(safeLink('/p', 'https://example.com/a/b')).toBe('https://example.com/p');
    expect(safeLink('http://example.com/../x')).toBe('http://example.com/x');
  });
});

describe('page matching host rule', () => {
  it('never takes pages from another site, including shared hosts and multi-label public suffixes', () => {
    const catalogDir = '/components/';
    const pagesOn = (origin: string, names: string[]) => names.map((n) => `${origin}${catalogDir}${n}`);
    // Same registrable domain: subdomains count.
    const same = matchPages(['button', 'card'], pagesOn('https://docs.example.com', ['button', 'card']), 'https://ui.example.com/');
    expect([...same.keys()].sort()).toEqual(['button', 'card']);
    // Another domain under a two-label public suffix is a different site.
    const coUk = matchPages(['button', 'card'], pagesOn('https://other.co.uk', ['button', 'card']), 'https://docs.example.co.uk/');
    expect([...coUk.keys()]).toEqual([]);
    const comAu = matchPages(['button', 'card'], pagesOn('https://other.com.au', ['button', 'card']), 'https://docs.example.com.au/');
    expect([...comAu.keys()]).toEqual([]);
    // A shared host tenant is a different site even though the second-level label matches.
    for (const [home, other] of [
      ['https://good.blogspot.com/', 'https://evil.blogspot.com'],
      ['https://good.wordpress.com/', 'https://evil.wordpress.com'],
      ['https://good.vercel.app/', 'https://evil.vercel.app'],
      ['https://good.netlify.app/', 'https://evil.netlify.app'],
      ['https://good.github.io/', 'https://evil.github.io'],
      ['https://good.pages.dev/', 'https://evil.pages.dev'],
      ['https://good.workers.dev/', 'https://evil.workers.dev'],
    ] as const) {
      const found = matchPages(['button', 'card'], pagesOn(other, ['button', 'card']), home);
      expect([...found.keys()], home).toEqual([]);
    }
    // The site's own subdomain and same host still count.
    expect([...matchPages(['button'], pagesOn('https://docs.example.co.uk', ['button']), 'https://docs.example.co.uk/').keys()]).toEqual(['button']);
    expect([...matchPages(['button'], pagesOn('https://www.example.co.uk', ['button']), 'https://example.co.uk/').keys()]).toEqual(['button']);
  });

  it('ignores locale paths, hashes, other origins and directories without a catalog name or enough items', () => {
    const found = matchPages(
      ['button', 'card', 'blog'],
      [
        'https://r.test/fr/components/button',
        'https://r.test/components/card#top',
        'https://other.test/components/blog',
        'https://r.test/random/blog',
        'https://r.test/components/button',
      ],
      'https://r.test/',
    );
    expect(Object.fromEntries(found)).toEqual({ button: 'https://r.test/components/button' });
    // A plain directory with three or more items counts as a listing.
    const three = matchPages(['a', 'b', 'c'], ['https://r.test/p/a', 'https://r.test/p/b', 'https://r.test/p/c'], 'https://r.test/');
    expect(three.size).toBe(3);
  });

  it('a shared-host home matches its own pages and never a lookalike host', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('good.blogspot.com', 'ui.vercel.app', 'docs.example.co.uk', 'example.com'),
        fc.constantFrom('evil.blogspot.com', 'evil.vercel.app', 'other.co.uk', 'other.com', 'example.com.evil.test'),
        (home, other) => {
          const urls = ['button', 'card'].map((n) => `https://${other}/components/${n}`);
          const found = matchPages(['button', 'card'], urls, `https://${home}/`);
          for (const url of found.values()) {
            const host = new URL(url).hostname;
            if (home === 'example.com') expect(host === 'example.com' || host.endsWith('.example.com'), url).toBe(true);
            else expect(host, url).toBe(home);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('untrusted text into records', () => {
  const nasty = fc.oneof(
    fc.constantFrom('<b>Bold</b>', '<scr<script>ipt>x', '</s</s>cript>', '<a<a<a>href=1>', 'plain text', 'Giá &amp; Bảng', '&#60;script&#62;x', '\u0000\u202e'),
    fc.string({ maxLength: 30 }),
  );

  it('parsePage cleans title/description, bounds them, and keeps only a public image URL', () => {
    fc.assert(
      fc.property(nasty, nasty, nasty, fc.constantFrom('https://example.com/', 'https://example.com/blog/post', 'http://127.0.0.1/'), (title, desc, image, base) => {
        const html = `<!doctype html><html><head><title>${title.replace(/</g, '&lt;')}</title><meta property="og:title" content="${title.replace(/"/g, '&quot;')}"><meta name="description" content="${desc.replace(/"/g, '&quot;')}"><meta property="og:image" content="${image.replace(/"/g, '&quot;')}"></head><body></body></html>`;
        const meta = parsePage(html, base);
        expect(meta.url).toBe(base);
        if (meta.title) {
          expect(meta.title.length).toBeLessThanOrEqual(150);
          if (!meta.title.includes('&lt;')) expect(meta.title).not.toMatch(tagPattern);
        }
        if (meta.description) expect(meta.description.length).toBeLessThanOrEqual(300);
        if (meta.image) {
          expect(() => publicUrl(meta.image!)).not.toThrow();
          expect(meta.image).not.toContain('127.0.0.1');
        }
        if (base.includes('127.0.0.1')) expect(meta.image).toBeUndefined();
      }),
      { numRuns: 150 },
    );
    // Relative image links resolve against a public page and private ones are dropped.
    expect(parsePage('<meta property="og:image" content="/img/a.png">', 'https://example.com/x').image).toBe('https://example.com/img/a.png');
    expect(parsePage('<meta property="og:image" content="http://10.0.0.1/a.png">', 'https://example.com/x').image).toBeUndefined();
    expect(parsePage('<meta property="og:image" content="javascript:alert(1)">', 'https://example.com/x').image).toBeUndefined();
  });

  it('registry parsing strips tags, keeps unique names, and never builds an unsafe link or install command', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            name: fc.oneof(nasty, fc.constantFrom('button', 'card', 'button-demo', 'example', 'x/y', 'a b')),
            description: fc.oneof(nasty, fc.constantFrom('plain')),
            type: fc.constantFrom('registry:ui', 'registry:block', 'registry:example', 'registry:hook', 'other'),
            url: nasty,
          }),
          { maxLength: 8 },
        ),
        (items) => {
          const source: Source = { id: 's', name: 'S', kind: 'component', group: 'g', adapter: 'shadcn-registry', licence: 'MIT', price: 'free' };
          const out = parseRegistry({ items }, { id: 'r', namespace: '@r', template: 'https://r.example/r/{name}.json', source }, 'https://r.example/r/registry.json');
          expect(new Set(out.map((r) => r.name)).size).toBe(out.length);
          for (const r of out) {
            expect(r.description ?? '').not.toMatch(tagPattern);
            expect(r.name).not.toMatch(tagPattern);
            expect(r.kind).not.toBe('example' as never);
            for (const link of Object.values(r.links ?? {})) {
              if (link === r.links.install) continue;
              expect(() => publicUrl(link)).not.toThrow();
            }
            if (r.links.install) {
              const prefix = 'npx shadcn@latest add ';
              expect(r.links.install.startsWith(prefix)).toBe(true);
              const arg = r.links.install.slice(prefix.length);
              expect(arg.length).toBeGreaterThan(0);
              expect(arg).not.toMatch(/[\s"'`$;&|<>\\]/);
            }
            for (const image of r.images ?? []) expect(() => publicUrl(image.url)).not.toThrow();
          }
        },
      ),
      { numRuns: 100 },
    );
    // Malformed directory entries are skipped, not fatal.
    expect(() => parseDirectory([null, 42, {}, { name: '@ok', url: 'https://r.example/{name}' }] as never)).not.toThrow();
    const dir = parseDirectory([null, 42, {}, { name: '@ok', url: 'https://r.example/{name}' }, { name: 'bad name', url: 'https://r.example/{name}' }, { name: '@x', url: 'http://127.0.0.1/{name}' }] as never);
    expect(dir.map((r) => r.name)).toEqual(['@ok']);
  });

  it('condense turns a registry of hundreds of glyphs into one icon-set and drops mirrors', () => {
    const target = { id: 'r', namespace: '@r', template: 'https://r.example/r/{name}.json', description: '500 free icons for React', source: { id: 's' } };
    const glyphs = Array.from({ length: 120 }, (_, i) => ({
      id: `@r/icon-${i}`, name: `icon-${i}`, description: 'An icon for React', kind: 'component' as const, source: 's', links: {}, status: 'ok' as const, fetchedAt: 'x', provenance: { adapter: 'x', job: 'j' },
    }));
    const set = condense(glyphs, target);
    expect(set).toHaveLength(1);
    expect(set[0]).toMatchObject({ id: '@r/icons', kind: 'icon-set', attributes: { total: 120 } });
    expect(condense(glyphs.slice(0, 99), target)).toHaveLength(99);
    const mirrors = Array.from({ length: 220 }, (_, i) => ({ ...glyphs[0]!, id: `m${i}`, description: '[other] thing' }));
    expect(condense(mirrors, target)).toEqual([]);
  });

  it('font adapters clean names, sort weights/axes and keep the Fontshare Vietnamese correction', () => {
    fc.assert(
      fc.property(fc.constantFrom('satoshi', 'general-sans', 'switzer', 'cabinet-grotesk', 'other'), fc.shuffledSubarray([100, 400, 700, 900], { minLength: 1 }), fc.boolean(), (slug, weights, claimed) => {
        const styles = [...weights.map((w) => ({ is_variable: false, weight: { weight: w }, is_italic: false })), { is_variable: false, weight: { weight: 400 }, is_italic: true }];
        const [r] = parseFontshare([{ slug, name: '<b>Fam</b>', category: 'Sans', languages: claimed ? 'Vietnamese, English' : 'English', styles, axes: [{ property: 'wght', range_left: 100, range_right: 900, range_default: 400 }, { property: 'opsz', range_left: 8, range_right: 144, range_default: 12 }] }]);
        expect(r!.name).toBe('Fam');
        const a = r!.attributes as { weights: number[]; styles: string[]; axes: { tag: string }[]; vietnamese: boolean; vietnameseNote?: string };
        expect(a.weights).toEqual([...new Set([...weights, 400])].sort((x, y) => x - y));
        expect(a.styles).toEqual(['normal', 'italic']);
        expect(a.axes.map((x) => x.tag)).toEqual(['opsz', 'wght']);
        if (['satoshi', 'general-sans', 'switzer', 'cabinet-grotesk'].includes(slug)) {
          expect(a.vietnamese).toBe(false);
          expect(a.vietnameseNote).toContain('lack');
        } else {
          expect(a.vietnamese).toBe(claimed);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('package, GitHub and icon adapters keep links public and clean the text', () => {
    fc.assert(
      fc.property(nasty, nasty, (bad, cleanText) => {
        const pkg = parsePackage({
          name: 'pkg', version: '1.0.0', description: bad, license: bad, homepage: bad,
          repository: { url: `git+https://github.com/owner/repo.git` },
          keywords: [bad, 'ok'], peerDependencies: { react: '^18', [bad.slice(0, 5) || 'x']: '^1' }, dependencies: { vue: '^3' },
        });
        expect(pkg.description ?? '').not.toMatch(tagPattern);
        expect(pkg.frameworks?.map((f) => f.name)).toEqual(['react', 'vue']);
        if (pkg.homepage) expect(() => publicUrl(pkg.homepage!)).not.toThrow();
        expect(repoOf(pkg.repository)).toBe('owner/repo');
        const icon = parseIconify({ 'my-set': { name: bad, author: { name: bad, url: bad }, samples: ['a', '../x', 'b-c'], license: { spdx: 'MIT' }, tags: [bad] } });
        expect(icon).toHaveLength(1);
        expect(icon[0]!.name).not.toMatch(tagPattern);
        expect(icon[0]!.attributes?.author ?? '').not.toMatch(tagPattern);
        const links = icon[0]!.links!;
        if (links.repo) expect(() => publicUrl(links.repo!)).not.toThrow();
        expect(icon[0]!.images?.map((i) => i.url)).toEqual(['https://api.iconify.design/my-set/a.svg', 'https://api.iconify.design/my-set/b-c.svg']);
        expect(cleanText).toBe(cleanText);
      }),
      { numRuns: 100 },
    );
    for (const [input, want] of [
      ['https://github.com/owner/repo', 'owner/repo'],
      ['git+https://github.com/owner/repo.git', 'owner/repo'],
      ['git@github.com:owner/repo.git', 'owner/repo'],
      ['github:owner/repo', 'owner/repo'],
      ['https://github.com/owner/repo/tree/main', 'owner/repo'],
      ['https://gitlab.com/owner/repo', undefined],
      [undefined, undefined],
    ] as const) {
      expect(repoOf(input), String(input)).toBe(want);
    }
  });

  it('component lists keep only links of the same site and safe schemes', () => {
    const source: Source = { id: 'lib', name: 'Lib', url: 'https://lib.test/', kind: 'component', group: 'g', adapter: 'component-list', licence: 'MIT', price: 'free' };
    const llms = [
      '- [Button](https://other.test/components/button): from elsewhere',
      '- [Card](https://lib.test/components/card): <b>Card</b> &amp; more',
      '- [Bad](javascript:alert(1)): no',
      '- [Private](http://127.0.0.1/components/x): no',
    ].join('\n');
    const entries = parseLlms(llms, 'https://lib.test/llms.txt');
    expect(entries.map((e) => e.url)).toEqual(['https://other.test/components/button', 'https://lib.test/components/card']);
    const out = components(entries, source, 'https://lib.test/llms.txt');
    expect(out.map((r) => r.id)).toEqual(['lib/card']);
    expect(out[0]!.description).toBe('Card & more');
    expect(parseSitemap('<urlset><url><loc>https://lib.test/components/a&amp;b</loc></url></urlset>')).toEqual(['https://lib.test/components/a&b']);
    const feed = parseLlms('- [<b>A</b>](https://lib.test/components/a): <scr<script>ipt>x\n- [No](https://lib.test/elsewhere): x', 'https://lib.test/llms.txt');
    const found = matched(feed, { ...source, match: '/components/([a-z]+)', image: 'https://lib.test/{1}.png' }, 'https://lib.test/list');
    expect(found.map((r) => r.id)).toEqual(['lib/a']);
    expect(found[0]!.name).toBe('A');
    expect(found[0]!.description ?? '').not.toMatch(tagPattern);
    expect(found[0]!.images?.[0]?.url).toBe('https://lib.test/a.png');
  });
});

