const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', middot: '·', copy: '©', reg: '®', trade: '™' };

/** Untrusted text to a single clean line: no HTML, no control or bidi characters, bounded length. */
export function clean(value: unknown, max = 300): string | undefined {
  if (typeof value !== 'string') return undefined;
  let s = value
    .replace(/&#(x?)([0-9a-f]+);/gi, (_, hex, n) => {
      const code = parseInt(n, hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/<\/?[a-zA-Z!][^>]*>/g, ' ')
    // A stray `<` or `</` left next to removed markup is an HTML fragment too; plain "a < b" stays.
    .replace(/<(?=[/!a-zA-Z])/g, ' ')
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return undefined;
  if (s.length > max) s = s.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '').trimEnd() + '…';
  return s;
}

/** Lower case without diacritics, so that "bang du lieu" finds "Bảng dữ liệu". */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase();

/** Folded words with a space on each side, so that a whole word or a phrase can be looked for as text. */
export const words = (folded: string) => ` ${folded.replace(/[^a-z0-9]+/g, ' ').trim()} `;

export const slug = (s: string) => fold(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export const titleCase = (s: string) => s.split(/[-_]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ');

export function compact<T extends object>(obj: T): T {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (v && typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)) delete (obj as Record<string, unknown>)[k];
  }
  return obj;
}
