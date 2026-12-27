import { fold } from './text.js';

/** The closed list of looks a source, registry, item or font can have. */
export const STYLES = [
  'pixel', 'retro-os', 'terminal', 'neobrutalism', 'neumorphism', 'glass', 'hand-drawn', 'skeuomorphic',
  'sci-fi', 'material', 'fluent', 'apple', 'minimal', 'editorial', 'playful', 'corporate', 'brutalist',
  'dense', 'monospace', 'handwriting', 'display',
] as const;
export type Style = (typeof STYLES)[number];

const ORDER = new Map<string, number>(STYLES.map((s, n) => [s, n]));

/** Words and phrases that ask for a look, folded: no accents, lower case. */
const TRIGGERS: Record<Style, string[]> = {
  pixel: ['pixel', 'pixels', '8-bit', '8 bit', '8bit', 'diem anh', 'pixel art', 'hoai co'],
  'retro-os': ['retro-os', 'retro os', 'retro', 'hoai co', 'win95', 'win98', 'win xp', 'windows 95', 'windows 98', 'windows xp', 'crt', 'classic mac'],
  terminal: ['terminal', 'console', 'command line', 'tty', 'shell'],
  neobrutalism: ['neobrutalism', 'neo-brutalism', 'neo brutalism', 'brutalist', 'brutalism'],
  neumorphism: ['neumorphism', 'neumorphic', 'claymorphism', 'soft ui', 'clay'],
  glass: ['glass', 'glassmorphism', 'glassmorphic', 'liquid glass', 'kinh mo', 'frosted'],
  'hand-drawn': ['hand-drawn', 'hand drawn', 'handdrawn', 'sketch', 'sketchy', 'doodle', 'rough', 've tay'],
  skeuomorphic: ['skeuomorphic', 'skeuomorphism', 'skeuomorph', 'glossy'],
  'sci-fi': ['sci-fi', 'scifi', 'futuristic', 'cyberpunk', 'tron', 'holographic', 'hud'],
  material: ['material', 'material design', 'material you'],
  fluent: ['fluent', 'windows 11', 'microsoft fluent'],
  apple: ['apple', 'ios', 'macos', 'cupertino', 'human interface'],
  minimal: ['minimal', 'minimalist', 'clean'],
  editorial: ['editorial', 'magazine', 'news', 'typographic'],
  playful: ['playful', 'cute', 'kawaii', 'candy'],
  corporate: ['corporate', 'enterprise', 'business', 'saas', 'admin'],
  brutalist: ['brutalist', 'brutalism', 'neo-brutalism', 'neobrutalism'],
  dense: ['dense', 'compact', 'data-dense'],
  monospace: ['monospace', 'mono', 'fixed-width', 'fixed width'],
  handwriting: ['handwriting', 'handwritten', 'script', 'cursive', 'brush', 'calligraphy', 'viet tay'],
  display: ['display', 'decorative', 'headline'],
};

/** English words that ask for a style directly: "pixel", "brutalist", "vẽ tay", "kính mờ". */
export const STYLE_WORDS: [string, Style[]][] = [
  ['pixel', ['pixel']], ['pixels', ['pixel']], ['8-bit', ['pixel']], ['8 bit', ['pixel']], ['8bit', ['pixel']],
  ['diem anh', ['pixel']], ['pixel art', ['pixel']], ['hoai co', ['pixel', 'retro-os']],
  ['retro', ['retro-os']], ['retro-os', ['retro-os']], ['crt', ['retro-os']], ['win95', ['retro-os']], ['win98', ['retro-os']],
  ['terminal', ['terminal']], ['console', ['terminal']],
  ['neobrutalism', ['neobrutalism', 'brutalist']], ['neo-brutalism', ['neobrutalism', 'brutalist']], ['brutalist', ['brutalist', 'neobrutalism']], ['brutalism', ['brutalist', 'neobrutalism']],
  ['neumorphism', ['neumorphism']], ['claymorphism', ['neumorphism']],
  ['glass', ['glass']], ['glassmorphism', ['glass']], ['liquid glass', ['glass']], ['kinh mo', ['glass']],
  ['hand-drawn', ['hand-drawn']], ['hand drawn', ['hand-drawn']], ['sketch', ['hand-drawn']], ['ve tay', ['hand-drawn']],
  ['skeuomorphic', ['skeuomorphic']], ['sci-fi', ['sci-fi']], ['cyberpunk', ['sci-fi']],
  ['material', ['material']], ['fluent', ['fluent']], ['apple', ['apple']], ['ios', ['apple']],
  ['minimal', ['minimal']], ['minimalist', ['minimal']], ['editorial', ['editorial']], ['playful', ['playful']],
  ['corporate', ['corporate']], ['dense', ['dense']],
];

/** Folded trigger phrases and the styles they ask for. */
const PHRASES_WIDTH = Math.max(...STYLE_WORDS.map(([w]) => w.split(' ').length));

interface Found { start: number; end: number; styles: Style[]; phrase: string }

/** Style words in a folded query, longest phrases first. */
export function styleWordsIn(text: string): Found[] {
  const tokens = fold(text).split(/\s+/).filter(Boolean);
  const out: Found[] = [];
  for (let i = 0; i < tokens.length; ) {
    let hit: { n: number; styles: Style[]; phrase: string } | undefined;
    for (let n = Math.min(PHRASES_WIDTH, tokens.length - i); n >= 1 && !hit; n--) {
      const phrase = tokens.slice(i, i + n).join(' ');
      const found = STYLE_WORDS.find(([w]) => w === phrase);
      if (found) hit = { n, styles: found[1], phrase };
    }
    if (hit) {
      out.push({ start: i, end: i + hit.n, styles: hit.styles, phrase: hit.phrase });
      i += hit.n;
    } else i++;
  }
  return out;
}

/** Words that make a plain query match records of a style, put in the search text but never in the embedded text. */
export function styleHay(styles: readonly string[] | undefined): string {
  if (!styles?.length) return '';
  const words = new Set<string>();
  for (const s of styles) for (const w of TRIGGERS[s as Style] ?? []) words.add(w);
  for (const [w, list] of STYLE_WORDS) if (list.some((s) => styles.includes(s))) words.add(w);
  return [...words].join(' ');
}

export function sortStyles(styles: readonly string[]): Style[] {
  return [...new Set(styles)].filter((s): s is Style => ORDER.has(s)).sort((a, b) => ORDER.get(a)! - ORDER.get(b)!);
}

/** Families from the font feeds' checked list that are pixel fonts. */
const PIXEL_FONTS = new Set([
  'vt323', 'handjet', 'tiny5', 'press start 2p', 'silkscreen', 'pixelify sans', 'dotgothic16', 'micro 5', 'micro 5 charted',
  'jersey 10', 'jersey 15', 'jersey 20', 'jersey 25', 'jersey 10 charted', 'jersey 15 charted', 'jersey 20 charted', 'jersey 25 charted',
  'jacquard 12', 'jacquard 24', 'jacquard 12 charted', 'jacquard 24 charted', 'jacquarda bastarda 9', 'jacquarda bastarda 9 charted',
]);

/** Styles of one font family from its feed category/tags and the checked pixel list. */
export function fontStyles(name: string, category?: string, tags?: string[]): Style[] {
  const out: Style[] = [];
  const cat = `${category ?? ''} ${(tags ?? []).join(' ')}`.toLowerCase();
  if (PIXEL_FONTS.has(fold(name).replace(/\s+/g, ' ').trim())) out.push('pixel');
  if (/mono/.test(cat)) out.push('monospace');
  if (/handwrit|script|brush|cursive|calligraph/.test(cat)) out.push('handwriting');
  if (/display|decorative/.test(cat)) out.push('display');
  return sortStyles(out);
}
