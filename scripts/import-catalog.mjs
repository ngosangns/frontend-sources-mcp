// Converts the Markdown catalog (Vietnamese tables) into sources.json.
// Usage: node scripts/import-catalog.mjs <catalog.md> [sources.json]
// sources.json is the input of the fetch scripts from then on and can be edited by hand.
import { readFileSync, writeFileSync } from 'node:fs';

const [input, output = 'sources.json'] = process.argv.slice(2);
if (!input) throw new Error('usage: import-catalog.mjs <catalog.md> [sources.json]');

const GROUPS = {
  '1a': ['registry-solid-agnostic', 'registry'], '1b': ['registry-react', 'registry'], '1c': ['registry-vue-svelte-html', 'registry'],
  '2': ['layout', 'layout'], '3a': ['headless', 'library'], '3b': ['components-react', 'library'], '3c': ['agent-ui', 'library'],
  '3d': ['components-vue', 'library'], '3e': ['components-tailwind', 'library'], '3f': ['components-css', 'library'],
  '3g': ['design-system', 'library'], '3h': ['desktop-and-paid', 'library'], '4a': ['charts', 'library'], '4b': ['tables', 'library'],
  '4c': ['forms-dates', 'library'], '4d': ['toast-command', 'library'], '4e': ['drag-drop-diagrams', 'library'], '4f': ['editors', 'library'],
  '4g': ['loading', 'library'], '4h': ['pdf-math-color', 'library'], '5': ['motion-graphics', 'library'], '6a': ['font-providers', 'font-provider'],
  '6b': ['ui-fonts', 'font'], '6c': ['non-google-fonts', 'font'], '6d': ['mono-fonts', 'font'], '6e': ['font-tools', 'tool'],
  '7a': ['component-workshops', 'tool'], '7b': ['testing', 'tool'], '7c': ['build', 'tool'], '7d': ['css-tools', 'tool'],
  '7e': ['color-tokens', 'tool'], '7f': ['builders-data', 'tool'], '8a': ['design-skills', 'tool'], '8b': ['icons-images', 'tool'],
  '8c': ['inspiration', 'inspiration'],
};

// npm package names for rows that only say "npm" (checked against registry.npmjs.org).
const NPM = {
  'virtua': 'virtua', 'react-resizable-panels': 'react-resizable-panels', 'allotment': 'allotment', 'react-grid-layout': 'react-grid-layout',
  'masonic': 'masonic', 'react-virtuoso': 'react-virtuoso', 'vaul': 'vaul', 'utopia': 'utopia-core', 'react-aria': 'react-aria', 'headless-ui': '@headlessui/react',
  'bits-ui': 'bits-ui', 'melt-ui': '@melt-ui/svelte', 'heroui': '@heroui/react', 'mantine': '@mantine/core', 'semi-design': '@douyinfe/semi-ui',
  'tamagui': 'tamagui', 'arco-design': '@arco-design/web-react', 'astryx': '@astryxdesign/core', 'carbon': '@carbon/react',
  'nuxt-ui': '@nuxt/ui', 'naive-ui': 'naive-ui', 'element-plus': 'element-plus', 'primevue': 'primevue', 'vuetify': 'vuetify', 'quasar': 'quasar',
  'varlet': '@varlet/ui', 'vuestic': 'vuestic-ui', 'chakra-ui-vue': '@chakra-ui/vue-next', 'arco-design-vue': '@arco-design/web-vue',
  'maz-ui': 'maz-ui', 'inkline': '@inkline/inkline', 'una-ui': '@una-ui/nuxt', 'buefy': 'buefy', 'flowbite': 'flowbite', 'konsta-ui': 'konsta',
  'tw-elements': 'tw-elements', 'shoelace': '@shoelace-style/shoelace', 'bulma': 'bulma', 'uikit': 'uikit', 'pico-css': '@picocss/pico',
  'tachyons': 'tachyons', 'vs-code-elements': '@vscode-elements/elements', 'layui': 'layui', '98-css': '98.css', 'fluent': '@fluentui/react-components',
  'primer': '@primer/react', 'atlassian-design-system': '@atlaskit/button', 'vant': 'vant', 'framework7': 'framework7',
  'uplot': 'uplot', 'apache-echarts': 'echarts', 'chart-js': 'chart.js', 'd3': 'd3', 'charts-css': 'charts.css', 'g2plot': '@antv/g2plot',
  'solid-chartjs': 'solid-chartjs', 'recharts': 'recharts', 'visx': '@visx/visx', 'victory': 'victory', 'ag-grid': 'ag-grid-community',
  'revogrid': '@revolist/revogrid', 'handsontable': 'handsontable', 'modular-forms': '@modular-forms/solid', 'valibot': 'valibot',
  'react-hook-form': 'react-hook-form', 'react-daypicker': 'react-day-picker', 'date-fns': 'date-fns', 'day-js': 'dayjs', 'flatpickr': 'flatpickr',
  'solid-sonner': 'solid-sonner', 'solid-toast': 'solid-toast', 'sonner': 'sonner', 'cmdk-solid': 'cmdk-solid', 'ninja-keys': 'ninja-keys', 'cmdk': 'cmdk',
  'sortablejs': 'sortablejs', 'swapy': 'swapy', 'react-flow': '@xyflow/react', 'rete': 'rete', 'tiptap': '@tiptap/core', 'lexical': 'lexical',
  'monaco': 'monaco-editor', 'milkdown': '@milkdown/core', 'quill': 'quill', 'slate': 'slate', 'plate': 'platejs', 'mdxeditor': '@mdxeditor/editor',
  'ldrs': 'ldrs', 'spinkit': 'spinkit', 'loaders-css': 'loaders.css', 'boneyard': 'boneyard-js', 'react-spinners': 'react-spinners',
  'react-loading-skeleton': 'react-loading-skeleton', 'react-pdf-highlighter-plus': 'react-pdf-highlighter-plus', 'mathlive': 'mathlive', 'iro-js': '@jaames/iro',
  'solid-motionone': 'solid-motionone', 'anime-js': 'animejs', 'lottie': 'lottie-web', 'motion-canvas': '@motion-canvas/core', 'animate-css': 'animate.css',
  'shifty': 'shifty', 'ola': 'ola', 'lax-js': 'lax.js', 'liquid-glass-react': 'liquid-glass-react', 'pixijs': 'pixi.js', 'konva': 'konva',
  'two-js': 'two.js', 'tsparticles': '@tsparticles/engine', 'particles-js': 'particles.js', 'react-three-fiber': '@react-three/fiber', 'tresjs': '@tresjs/core',
  'subset-font': 'subset-font', 'glyphhanger': 'glyphhanger', 'fontaine': 'fontaine', 'capsize': '@capsizecss/core',
  'storybook': 'storybook', 'storybook-solidjs-vite': 'storybook-solidjs-vite', 'histoire': 'histoire', 'ladle': '@ladle/react', 'react-cosmos': 'react-cosmos',
  'shadscan': 'shadscan', 'react-scan': 'react-scan', 'pa11y': 'pa11y', 'playwright': '@playwright/test', 'vitest-visual-regression': 'vitest',
  'backstopjs': 'backstopjs', 'lighthouse': 'lighthouse', 'unlighthouse': 'unlighthouse', 'web-vitals': 'web-vitals', 'size-limit': 'size-limit', 'knip': 'knip',
  'vite': 'vite', 'vite': 'vite', 'rsbuild': '@rsbuild/core', 'swc': '@swc/core', 'vinext': 'vinext', 'astro': 'astro', 'tailwind-css': 'tailwindcss',
  'unocss': 'unocss', 'panda-css': '@pandacss/dev', 'vanilla-extract': '@vanilla-extract/css', 'linaria': '@linaria/core', 'pigment-css': '@pigment-css/react',
  'kuma-ui': '@kuma-ui/core', 'open-props': 'open-props', 'lightning-css': 'lightningcss', 'postcss': 'postcss', 'purgecss': 'purgecss', 'stylelint': 'stylelint',
  'adobe-leonardo': '@adobe/leonardo-contrast-colors', 'open-color': 'open-color', 'style-dictionary': 'style-dictionary', 'terrazzo': '@terrazzo/cli',
  'grapesjs': 'grapesjs', 'web-haptics': 'web-haptics', 'phosphor-icons': '@phosphor-icons/core', 'heroicons': 'heroicons', 'remix-icon': 'remixicon',
  'simple-icons': 'simple-icons', 'css-gg': 'css.gg', 'material-web': '@material/web', 'lucide': 'lucide', 'tabler-icons': '@tabler/icons',
  'unplugin-icons': 'unplugin-icons', 'split-js': 'split.js', 'rc-dock': 'rc-dock', 'axe-core': 'axe-core', 'mvp-css': 'mvp.css',
};

// Registries that are not at <site>/r/{name}.json.
const REGISTRY_URLS = {
  'shadcn-ui': 'https://ui.shadcn.com/r/styles/new-york-v4/{name}.json',
  'shadcn-svelte': 'https://shadcn-svelte.com/registry/{name}.json',
  zaidan: 'https://zaidan.carere.dev/r/kobalte/{name}.json',
};

// Sources whose component list needs to be told where it is: a page, and which of its links are components.
const C = '([a-z0-9-]+)';
const LISTS = {
  'shadcn-solid': { list: 'https://shadcn-solid.netlify.app/docs/introduction', match: `/docs/components/${C}$` },
  'radix-primitives': { list: 'https://www.radix-ui.com/primitives/docs/overview/introduction', match: `/primitives/docs/(?:components|utilities)/${C}$` },
  'headless-ui': { list: 'https://headlessui.com/react/menu', match: `^https://headlessui\\.com/react/${C}$` },
  'floating-ui': { list: 'https://floating-ui.com/docs/getting-started', match: '^https://floating-ui\\.com/docs/([A-Za-z0-9-]+)$', skip: 'getting-started|tutorial|motivation|migration|platform|virtual-elements|misc|detectoverflow|react-examples|react-native|vue' },
  bulma: { list: 'https://bulma.io/documentation/', match: `/documentation/(?:elements|components|form|layout|grid|columns)/${C}/$`, skip: 'general' },
  uikit: { list: 'https://getuikit.com/docs/introduction', match: `^https://getuikit\\.com/docs/${C}$`, skip: 'introduction|installation|less|sass|javascript|webpack|custom-icons|avoiding-conflicts|accessibility|rtl|migration|changelog' },
  'vs-code-elements': { list: 'https://vscode-elements.github.io/guides/getting-started/', match: `/components/${C}/?$` },
  layui: { list: 'https://layui.dev/docs/2/', match: `/docs/2/${C}/$`, skip: 'i18n|versions|component|layout' },
  '98-css': { list: 'https://jdan.github.io/98.css/', match: `^https://jdan\\.github\\.io/98\\.css/#${C}$`, skip: 'intro|components|developing|publishing|issues|window-contents' },
  tachyons: { list: 'https://tachyons.io/components/', match: `/components/#${C}$` },
  'pico-css': { list: 'https://picocss.com/docs', match: `^https://picocss\\.com/docs/${C}$`, skip: 'maintenance|version-picker|color-schemes|conditional|rtl|css-variables|sass|colors|usage|quick-start|brand|customization' },
  framework7: { list: 'https://framework7.io/docs/', match: `/docs/${C}\\.html$`, skip: 'introduction|dom7|kitchen-sink|installation|package|init-app|migration-.*|events|routes|router-component|app-layout|rtl-layout|lazy-modules|utils|template7|release-notes' },
  carbon: { list: 'https://www.carbondesignsystem.com/building-blocks/core/components/overview/components', match: `/core/components/${C}$`, skip: 'overview' },
  '21st-dev': { list: 'https://21st.dev/sitemap.xml', match: '^https://21st\\.dev/@([^/]+)/components/([^/?#]+)$', image: 'https://21st.dev/og/component/{1}/{2}' },
};

export const slug = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function frameworks(text) {
  if (!text || text === '—') return [];
  const out = [];
  const add = (name, versions) => { if (!out.some((f) => f.name === name)) out.push(versions?.length ? { name, range: versions.join(' || ') } : { name }); };
  const solidVersions = [];
  if (/Solid\s*1/.test(text)) solidVersions.push('^1');
  if (/Solid\s*2|Solid\s*1 và 2/.test(text)) solidVersions.push('^2');
  const from = /Solid từ (\d+(\.\d+)?)/.exec(text);
  const table = [
    [/\bReact Native\b/, 'react-native'], [/\bReact\b(?! Native)|\bNext(\.js)?\b|shadcn/i, 'react'], [/\bVue\b|\bNuxt\b/, 'vue'], [/\bSvelte\b/, 'svelte'],
    [/\bSolid(JS)?\b/, 'solid'], [/\bAngular\b/, 'angular'], [/\bAstro\b/, 'astro'], [/\bQwik\b/, 'qwik'], [/\bPreact\b/, 'preact'],
    [/Web [Cc]omponents?/, 'web-components'], [/JS thuần|TS thuần|^JS\b|^TS\b|framework-agnostic|Không phụ thuộc/, 'vanilla'], [/\bHTML\b/, 'html'],
    [/\bCSS\b|UnoCSS|Tailwind/, 'css'], [/Tailwind/, 'tailwind'], [/\bRust\b/, 'rust'], [/\bGPUI\b/i, 'gpui'], [/Alpine/, 'alpine'],
    [/Headless/, 'headless'], [/Mọi (web|nền)|Nhiều|Đa nền tảng/, 'any'], [/\bSVG\b/, 'svg'], [/\bFigma\b/, 'figma'], [/\bBlazor\b/, 'blazor'],
  ];
  for (const [re, name] of table) if (re.test(text)) add(name, name === 'solid' ? (from ? [`>=${from[1]}`] : solidVersions) : undefined);
  return out;
}

function licence(text) {
  if (!text || text === '—' || /chưa kiểm/.test(text) && !/OFL|MIT/.test(text)) return undefined;
  if (/^không có/.test(text)) return 'none';
  if (/^thương mại/.test(text)) return 'commercial';
  if (/^Theo từng/.test(text)) return 'varies';
  if (/^riêng/.test(text)) return 'custom';
  if (/mã nguồn mở/.test(text)) return undefined;
  return text.replace(/^ITF FFL$/, 'ITF Free Font License').replace(/\s*\((theo [^)]*|kèm [^)]*|core|font|repo)\)/g, '').replace(/,\s*(MIT \(repo\))/, '')
    .replace(/ hoặc /g, ' OR ').replace(/thương mại/g, 'commercial').replace(/miễn phí có điều kiện/g, 'royalty-free')
    .replace(/trả phí/g, 'paid').replace(/phi commercial royalty-free/g, 'free for non-commercial use').replace(/Chủ yếu /, '').trim();
}

function price(cell, lic) {
  if (cell) {
    if (/Miễn phí \+ trả phí/.test(cell)) return 'freemium';
    if (/^Miễn phí/.test(cell)) return 'free';
    if (/Trả phí|Thuê bao/.test(cell)) return 'paid';
    return undefined;
  }
  if (lic === 'commercial') return 'paid';
  if (lic && /^(MIT|Apache|BSD|ISC|MPL|OFL|CC0|LGPL)/.test(lic)) return /paid|commercial/.test(lic) ? 'freemium' : 'free';
  return undefined;
}

const sources = [];
const ids = new Set();
let section, sub, header;
for (const line of readFileSync(input, 'utf8').split('\n')) {
  if (line.startsWith('## ')) { section = /^## (\d+)/.exec(line)?.[1]; sub = undefined; }
  else if (line.startsWith('### ')) sub = /^### (\d+[a-z])/.exec(line)?.[1];
  else if (line.startsWith('|')) {
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (/^[-: ]*$/.test(cells[0])) continue;
    if (['Tên', 'Nguồn', 'Font', 'Công cụ', '#'].includes(cells[0])) { header = cells; continue; }
    if (header[0] === '#' || !section) continue;
    const col = (...names) => { for (const n of names) { const i = header.findIndex((h) => h.startsWith(n)); if (i >= 0) return cells[i]; } };
    const link = /\[([^\]]+)\]\(([^)]+)\)/.exec(cells[0]);
    const rawName = (link ? link[1] : cells[0]).replace(/[★⚙]/g, '').trim();
    const name = rawName.replace(/\s*\((tên cũ|kế nhiệm)[^)]*\)/, '').trim();
    let id = slug(name.replace(/\s*\((?!.*Plot)[^)]*\)/g, '')) || slug(name);
    for (let n = 2; ids.has(id); n++) id = `${slug(name)}-${n}`;
    ids.add(id);
    const [category, kind] = GROUPS[sub ?? section];
    const url = link?.[2];
    const gh = url && /^https:\/\/github\.com\/([^/]+\/[^/#?]+)/.exec(url)?.[1];
    const desc = col('Mô tả', 'Hợp với');
    const fwCell = col('Framework');
    const install = col('Cài', 'Lấy về');
    let lic = licence(col('Licence'));
    if (['6b', '6d'].includes(sub)) lic = 'OFL-1.1';
    const s = { id, name, url, kind, group: category };
    if (gh) s.repo = gh.replace(/\.git$/, '');
    const fw = frameworks(fwCell);
    if (fw.length) s.frameworks = fw;
    if (lic) s.licence = lic;
    const p = price(col('Giá'), lic);
    if (p) s.price = p;
    const pkgs = [...(install ?? '').matchAll(/`((?:@[\w.-]+\/)?[\w.*-]+(?:@[\d.]+)?)`/g)].map((m) => m[1].replace(/(?<=.)@[\d.]+$/, ''))
      .filter((x) => /npm/.test(install) && !x.includes('*') && !x.includes(' '));
    if (NPM[id]) s.npm = [...new Set([NPM[id], ...pkgs])];
    else if (pkgs.length) s.npm = [...new Set(pkgs)];
    const vn = col('VN');
    s.note = [desc, ['6b', '6d'].includes(sub) ? undefined : vn && vn.replace(/[✅❌]\s*/, '')].filter(Boolean).join('. ').replace(/\*\*/g, '').replace(/`/g, '');
    if (vn) s.vietnamese = vn.startsWith('✅');

    // Which adapter fetches the items behind this source.
    if (id === 'shadcn-registry-directory') Object.assign(s, { adapter: 'registry-directory', kind: 'registry' });
    else if (id === 'google-fonts') s.adapter = 'google-fonts';
    else if (id === 'fontsource') s.adapter = 'fontsource';
    else if (id === 'fontshare') s.adapter = 'fontshare';
    else if (id === 'iconify') s.adapter = 'iconify';
    else if (['6b', '6d'].includes(sub)) s.adapter = 'google-font-family';
    else if (/fontshare\.com\/fonts\//.test(url ?? '')) s.adapter = 'fontshare-family';
    else if (section === '1') s.adapter = 'shadcn-registry';
    else if (section === '3' && sub !== '3h' && url) s.adapter = 'component-list';
    else s.adapter = 'page';
    if (section === '8' && /icon/i.test(`${name} ${desc}`) && sub === '8b') s.kind = 'icon-set';
    if (sub === '8a' && /Skill/.test(fwCell ?? '')) s.kind = 'skill';
    if (REGISTRY_URLS[id]) s.registry = REGISTRY_URLS[id];
    if (LISTS[id]) Object.assign(s, LISTS[id], { adapter: 'component-list' });
    sources.push(s);
  }
}

writeFileSync(output, `[\n${sources.map((s) => JSON.stringify(s)).join(',\n')}\n]\n`);
console.log(`${sources.length} sources written to ${output}`);
