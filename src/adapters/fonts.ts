import { fontStyles } from '../styles.js';
import { clean, compact, slug } from '../text.js';
import { getJson, once, type Context, type ItemRecord } from './context.js';

export const GOOGLE_URL = 'https://fonts.google.com/metadata/fonts';
export const FONTSOURCE_URL = 'https://api.fontsource.org/v1/fonts';
export const FONTSHARE_URL = 'https://api.fontshare.com/v2/fonts';
export const BUNNY_URL = 'https://fonts.bunny.net/list';

/** Fontshare families whose metadata lists Vietnamese although the font files lack the glyphs. */
const NO_VIETNAMESE: Record<string, number> = { satoshi: 92, 'general-sans': 96, switzer: 92, 'cabinet-grotesk': 88 };

export function parseGoogle(data: any): ItemRecord[] {
  return data.familyMetadataList.map((f: any): ItemRecord => {
    const family = clean(f.family, 100)!;
    const styles = Object.keys(f.fonts ?? {});
    return compact({
      id: `google-fonts/${slug(family)}`,
      name: family,
      kind: 'font' as const,
      source: 'google-fonts',
      category: clean(f.category, 50),
      tags: [...new Set([f.stroke, ...(f.classifications ?? [])].map((t) => clean(t, 50)).filter(Boolean))] as string[],
      styles: fontStyles(family, f.category, [f.stroke, ...(f.classifications ?? [])].filter(Boolean) as string[]),
      attributes: compact({
        weights: [...new Set(styles.map((s) => parseInt(s, 10)).filter(Boolean))],
        styles: [styles.some((s) => !s.endsWith('i')) && 'normal', styles.some((s) => s.endsWith('i')) && 'italic'].filter(Boolean),
        axes: (f.axes ?? []).map((a: any) => ({ tag: clean(a.tag, 8), min: a.min, max: a.max, default: a.defaultValue })),
        subsets: (f.subsets ?? []).filter((s: string) => s !== 'menu'),
        variable: (f.axes ?? []).length > 0,
        vietnamese: (f.subsets ?? []).includes('vietnamese'),
        designers: (f.designers ?? []).map((d: unknown) => clean(d, 80)).filter(Boolean),
        lastModified: f.lastModified,
      }),
      links: {
        page: `https://fonts.google.com/specimen/${encodeURIComponent(family).replace(/%20/g, '+')}`,
        css: `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}`,
      },
      price: 'free' as const,
      provenanceUrl: GOOGLE_URL,
    });
  });
}

export function parseFontsource(list: any[], axes: Record<string, any> = {}): ItemRecord[] {
  return list.map((f): ItemRecord => {
    const id = slug(f.id);
    const variable = f.variable === true;
    return compact({
      id: `fontsource/${id}`,
      name: clean(f.family, 100)!,
      kind: 'font' as const,
      source: 'fontsource',
      category: clean(f.category, 50),
      styles: fontStyles(f.family, f.category),
      attributes: compact({
        weights: f.weights,
        styles: f.styles,
        subsets: f.subsets,
        variable,
        axes: Object.entries(axes[f.id]?.axes ?? {}).map(([tag, a]: [string, any]) => ({ tag, min: Number(a.min), max: Number(a.max), default: Number(a.default) })),
        vietnamese: (f.subsets ?? []).includes('vietnamese'),
        origin: clean(f.type, 30),
        lastModified: f.lastModified,
      }),
      links: {
        page: `https://fontsource.org/fonts/${id}`,
        install: `npm install ${variable ? `@fontsource-variable/${id}` : `@fontsource/${id}`}`,
      },
      licence: clean(f.license, 80),
      price: 'free' as const,
      provenanceUrl: FONTSOURCE_URL,
    });
  });
}

export function parseFontshare(fonts: any[]): ItemRecord[] {
  return fonts.map((f): ItemRecord => {
    const id = slug(f.slug);
    const claimed = String(f.languages ?? '').includes('Vietnamese');
    const missing = NO_VIETNAMESE[id];
    const styles: any[] = f.styles ?? [];
    return compact({
      id: `fontshare/${id}`,
      name: clean(f.name, 100)!,
      kind: 'font' as const,
      source: 'fontshare',
      category: clean(f.category, 50),
      description: clean(f.story),
      tags: (f.font_tags ?? []).map((t: any) => clean(t.name, 40)).filter(Boolean),
      styles: fontStyles(f.name, f.category, (f.font_tags ?? []).map((t: any) => t.name)),
      attributes: compact({
        // weight.number is Fontshare's own style code (1, 101, 401, ...); weight.weight is the CSS weight.
        weights: [...new Set(styles.filter((s) => !s.is_variable).map((s) => s.weight?.weight).filter((n) => n >= 1 && n <= 1000))].sort((a: any, b: any) => a - b),
        styles: [styles.some((s) => !s.is_italic) && 'normal', styles.some((s) => s.is_italic) && 'italic'].filter(Boolean),
        // The API returns the axes in a different order from one call to the next.
        axes: (f.axes ?? []).map((a: any) => ({ tag: clean(a.property, 8)!, min: a.range_left, max: a.range_right, default: a.range_default })).sort((a: any, b: any) => (a.tag < b.tag ? -1 : 1)),
        variable: (f.axes ?? []).length > 0,
        script: clean(f.script, 40),
        vietnamese: claimed && !missing,
        vietnameseNote: missing
          ? `Fontshare lists Vietnamese, but the font files lack ${missing} Vietnamese letters (checked in the catalog)`
          : claimed ? 'As listed by Fontshare; glyphs not checked' : undefined,
        designers: (f.designers ?? []).map((d: any) => clean(d.name, 80)).filter(Boolean),
        version: clean(f.version, 30),
      }),
      links: {
        page: `https://www.fontshare.com/fonts/${id}`,
        css: `https://api.fontshare.com/v2/css?f[]=${id}@400&display=swap`,
      },
      licence: f.license_type === 'sil_ofl' ? 'OFL-1.1' : f.license_type === 'itf_ffl' ? 'ITF Free Font License' : clean(f.license_type, 60),
      price: 'free' as const,
      provenanceUrl: FONTSHARE_URL,
    });
  });
}

export const googleFonts = once(async (ctx) => parseGoogle(await getJson(ctx, GOOGLE_URL)));

export const fontsourceFonts = once(async (ctx) => {
  const list = await getJson<any[]>(ctx, FONTSOURCE_URL);
  const axes = await getJson<Record<string, any>>(ctx, 'https://api.fontsource.org/v1/variable');
  return parseFontsource(list, axes);
});

export const fontshareFonts = once(async (ctx) => {
  const all: any[] = [];
  for (let offset = 0; offset < 5000; ) {
    const page = await getJson<any>(ctx, `${FONTSHARE_URL}?limit=100&offset=${offset}`);
    all.push(...page.fonts);
    offset += page.fonts.length;
    if (!page.has_more || !page.fonts.length) break;
  }
  return parseFontshare(all);
});


export function parseBunny(data: Record<string, any>): ItemRecord[] {
  return Object.entries(data).map(([key, f]: [string, any]): ItemRecord => {
    const id = slug(key);
    const subsets = Object.keys(f.variants ?? {});
    return compact({
      id: `bunny-fonts/${id}`,
      name: clean(f.familyName, 100)!,
      kind: 'font' as const,
      source: 'bunny-fonts',
      category: clean(f.category, 50),
      styles: fontStyles(f.familyName, f.category),
      attributes: compact({
        weights: f.weights,
        styles: f.styles,
        subsets,
        variable: f.isVariable === true,
        vietnamese: subsets.includes('vietnamese'),
        defaultSubset: clean(f.defSubset, 30),
      }),
      links: {
        page: `https://fonts.bunny.net/fonts/${id}`,
        css: `https://fonts.bunny.net/css?family=${encodeURIComponent(key)}:400&display=swap`,
      },
      price: 'free' as const,
      provenanceUrl: BUNNY_URL,
    });
  });
}

export const bunnyFonts = once(async (ctx) => parseBunny(await getJson<Record<string, any>>(ctx, BUNNY_URL)));

export const fontById = async (ctx: Context, provider: 'google' | 'fontshare', name: string) =>
  (await (provider === 'google' ? googleFonts : fontshareFonts)(ctx)).find((f) => f.id.endsWith(`/${slug(name)}`));

