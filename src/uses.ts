/** The closed list of jobs a tool does, given by hand in sources.json, and the words that ask for each. */
const WORDS = {
  'theme-editor': ['theme generator', 'theme editor', 'theme builder', 'theme creator'],
  palette: ['color palette generator', 'colour palette', 'color scheme', 'color tool'],
  'type-scale': ['type scale', 'typographic scale', 'font size scale'],
  'font-pairing': ['font pairing', 'font pair', 'font combination'],
  'font-subset': ['font subset', 'subsetting', 'font converter'],
  'font-metrics': ['font metrics', 'font fallback', 'font inspector'],
  'image-optimize': ['image optimizer', 'svg optimizer', 'compress image'],
  'code-image': ['code screenshot', 'code image', 'code snippet picture'],
  mockup: ['mockup', 'mockup generator', 'screenshot frame', 'device frame'],
  'a11y-test': ['accessibility test', 'accessibility checker', 'a11y', 'accessibility audit'],
  'visual-test': ['visual regression', 'visual test', 'screenshot comparison', 'screenshot test'],
  performance: ['performance audit', 'web vitals', 'bundle size', 'page speed'],
  workshop: ['component workshop', 'component playground', 'component explorer', 'stories'],
  tokens: ['design tokens', 'token pipeline', 'css variables'],
  'design-canvas': ['design tool', 'design canvas', 'figma alternative'],
  'site-builder': ['page builder', 'site builder', 'drag and drop website builder', 'visual editor'],
  'ai-builder': ['ai builder', 'ai design', 'generate ui from prompt'],
  lint: ['linter', 'lint', 'unused code'],
  build: ['build tool', 'bundler', 'compiler'],
  css: ['css framework', 'css in js', 'css tooling'],
} as const;

export type Use = keyof typeof WORDS;
export const USES = Object.keys(WORDS) as Use[];

export const sortUses = (uses: readonly string[]): Use[] => USES.filter((u) => uses.includes(u));

/** Put in the text a plain query is matched with, but, like looks, never in the text embedded for meaning search. */
export const useHay = (uses: readonly string[] | undefined) => (uses ?? []).flatMap((u) => [u, ...(WORDS[u as Use] ?? [])]).join('\n');
