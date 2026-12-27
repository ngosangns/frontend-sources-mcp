import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './store.js';
import { sortStyles, type Style } from './styles.js';

export interface RegistryOverride {
  /** Public GitHub repository of the registry, read when its own site refuses or has no index. */
  repo?: string;
  styles?: Style[];
}

/** Hand-written facts of directory registries: a GitHub fallback repository and the look they serve. */
export function loadOverrides(path = join(ROOT, 'registry-overrides.json')): Record<string, RegistryOverride> {
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, RegistryOverride>;
    const out: Record<string, RegistryOverride> = {};
    for (const [name, value] of Object.entries(data)) {
      if (!name.startsWith('@') || !value || typeof value !== 'object') continue;
      const repo = typeof value.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(value.repo) ? value.repo : undefined;
      const styles = Array.isArray(value.styles) ? sortStyles(value.styles) : undefined;
      out[name] = { repo, styles };
    }
    return out;
  } catch {
    return {};
  }
}
