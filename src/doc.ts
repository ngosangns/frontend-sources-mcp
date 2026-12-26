// The text of one record that meaning search embeds.
import { createHash } from 'node:crypto';
import type { CatalogRecord } from './types.js';

export function docOf(r: CatalogRecord): string {
  const title = r.title && r.title.toLowerCase() !== r.name.toLowerCase() ? ` (${r.title})` : '';
  return [`${r.name}${title}`, r.kind, r.category, (r.tags ?? []).slice(0, 8).join(' '), r.description ?? (r.attributes?.catalogNote as string | undefined)]
    .filter(Boolean).join('. ').slice(0, 300);
}

/** Vectors are stored by the text they were made from, so an update embeds only what is new or reads differently. */
export const docKey = (doc: string) => createHash('sha1').update(doc).digest('hex').slice(0, 24);
