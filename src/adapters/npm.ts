import { safeLink } from '../net/url.js';
import { clean, compact } from '../text.js';
import type { Framework } from '../types.js';
import { getJson, type Context } from './context.js';

export interface PackageInfo {
  name: string;
  version?: string;
  description?: string;
  licence?: string;
  keywords?: string[];
  peerDependencies?: Record<string, string>;
  frameworks?: Framework[];
  deprecated?: string;
  homepage?: string;
  repository?: string;
}

const FRAMEWORK_PACKAGES: Record<string, string> = {
  react: 'react', 'react-native': 'react-native', vue: 'vue', svelte: 'svelte', 'solid-js': 'solid', '@angular/core': 'angular',
  preact: 'preact', astro: 'astro', '@builder.io/qwik': 'qwik', '@qwik.dev/core': 'qwik', tailwindcss: 'tailwind',
};

const PKG = /^(@[\w.-]+\/)?[\w.-]+$/;

export function parsePackage(p: any): PackageInfo {
  const peers: Record<string, string> = {};
  for (const [k, v] of Object.entries(p.peerDependencies ?? {}).slice(0, 25)) {
    const key = clean(k, 100), range = clean(v, 100);
    if (key && range) peers[key] = range;
  }
  const frameworks: Framework[] = [];
  for (const [pkg, name] of Object.entries(FRAMEWORK_PACKAGES)) {
    const range = peers[pkg] ?? clean(p.dependencies?.[pkg], 100);
    if (range && !frameworks.some((f) => f.name === name)) frameworks.push({ name, range, via: 'peer' });
  }
  const repo = typeof p.repository === 'string' ? p.repository : p.repository?.url;
  return compact({
    name: p.name,
    version: clean(p.version, 60),
    description: clean(p.description),
    licence: clean(typeof p.license === 'string' ? p.license : p.license?.type, 80),
    keywords: Array.isArray(p.keywords) ? p.keywords.slice(0, 12).map((k: unknown) => clean(k, 40)).filter(Boolean) as string[] : undefined,
    peerDependencies: peers,
    frameworks,
    deprecated: clean(p.deprecated, 200),
    homepage: safeLink(p.homepage),
    repository: clean(repo, 200),
  });
}

export async function fetchPackage(ctx: Context, name: string): Promise<PackageInfo> {
  if (!PKG.test(name)) throw new Error(`invalid package name ${name}`);
  return parsePackage(await getJson(ctx, `https://registry.npmjs.org/${name.replace('/', '%2f')}/latest`, { robots: false }));
}
