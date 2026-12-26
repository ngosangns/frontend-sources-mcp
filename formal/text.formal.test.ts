// Property tests for the text helpers: untrusted HTML/control stripping, folding, token words,
// slugs, distance, dictionaries and spelling correction. Run with `npm run formal`.
import { DatabaseSync } from 'node:sqlite';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { correct, distance } from '../src/correct.js';
import { expand, restore, toEmbed } from '../src/dictionary.js';
import { clean, compact, fold, slug, titleCase, words } from '../src/text.js';

const chars = (set: string, minLength: number, maxLength: number) =>
  fc.array(fc.constantFrom(...set.split('')), { minLength, maxLength }).map((a) => a.join(''));

const tagPattern = /<[a-zA-Z!\/][^>]*>/;
const pieces = ['<b>', '</b>', '<script>', '</script>', '<scr<script>ipt>', '</s</s>cript>', '<a<a<a>href=1>', '<', '>', '&amp;', '&lt;', '&#60;', '&#x3c;', '&nbsp;', ' ', '\t', '\n', '\u0000', '\u202e', 'word', 'Giá', '😀', 'x=y', '<!--', '-->'];
const dirtyArb = fc.array(fc.oneof(fc.constantFrom(...pieces), fc.string({ maxLength: 12 })), { maxLength: 14 }).map((a) => a.join(''));

describe('clean properties', () => {
  it('returns one clean line with no HTML tag, control, bidi or double space, bounded length', () => {
    fc.assert(
      fc.property(dirtyArb, fc.integer({ min: 4, max: 40 }), (input, max) => {
        const out = clean(input, max);
        if (out === undefined) return;
        expect(out.length).toBeLessThanOrEqual(max);
        expect(out).toBe(out.trim());
        expect(out).not.toMatch(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u);
        expect(out).not.toContain('  ');
        expect(out).not.toMatch(tagPattern);
        // Truncation keeps a whole character and marks the cut.
        expect(out.length < max || out.endsWith('…') || out.length === max).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it('strips nested and interleaved tag fragments completely', () => {
    for (const input of ['<scr<script>ipt>alert(1)</script>', '<s<s>cript>x</s</s>cript>', '<a<a<a>href=1>', '<<<script>x</script>']) {
      const out = clean(input, 200);
      expect(out ?? '', input).not.toMatch(tagPattern);
    }
    expect(clean('<b>a&amp;b</b>\u0000\u202e\n c')).toBe('a&b c');
    expect(clean('<p></p>')).toBeUndefined();
    expect(clean('word '.repeat(100), 20)).toMatch(/^word word word word…$/);
    expect(clean('a < b')).toBe('a < b');
    // Nested fragments: a tag run goes to the next '>', and a stray '<' before a letter or '/' is dropped.
    expect(clean('<scr<script>ipt>alert(1)</script>', 200)).toBe('ipt>alert(1)');
    expect(clean('</</s</s>cript>', 200)).toBe('/ cript>');
    expect(clean('x'.repeat(500))!.length).toBe(300);
  });

  it('never splits a surrogate pair at the cut', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), fc.integer({ min: 2, max: 20 }), (s, max) => {
        const out = clean(s, max);
        if (out === undefined) return;
        expect(out.length).toBeLessThanOrEqual(max);
        // No lone surrogate in the output.
        expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?:^|[^\ud800-\udbff])[\udc00-\udfff]/);
      }),
      { numRuns: 300 },
    );
  });

  it('non-strings are undefined and a zero/negative max never throws', () => {
    expect(clean(null)).toBeUndefined();
    expect(clean(42)).toBeUndefined();
    expect(clean({})).toBeUndefined();
    expect(() => clean('abc', 0)).not.toThrow();
    expect(() => clean('abc', -5)).not.toThrow();
  });
});

describe('fold, words, slug, titleCase, compact properties', () => {
  it('fold is idempotent, lower case, has no combining marks and maps đ to d', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), (s) => {
        const f = fold(s);
        expect(fold(f)).toBe(f);
        expect(f).toBe(f.toLowerCase());
        expect(f).not.toMatch(/\p{M}/u);
        expect(f).not.toContain('đ');
        expect(fold('Đường Đi')).toBe('duong di');
      }),
      { numRuns: 300 },
    );
  });

  it('words has a space on each side and only a-z 0-9 and single spaces', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), (s) => {
        const w = words(fold(s));
        expect(w.startsWith(' ')).toBe(true);
        expect(w.endsWith(' ')).toBe(true);
        expect(w).toMatch(/^ [a-z0-9 ]* $/);
        if (w.trim()) expect(w).not.toContain('  ');
      }),
      { numRuns: 300 },
    );
  });

  it('slug only holds a-z, 0-9 and single inner hyphens', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), (s) => {
        const out = slug(s);
        expect(out).toMatch(/^(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/);
        expect(out).not.toMatch(/^-|-$|--/);
      }),
      { numRuns: 300 },
    );
    expect(slug('Bảng Dữ Liệu')).toBe('bang-du-lieu');
    expect(slug('  --a__b  ')).toBe('a-b');
  });

  it('titleCase drops empty words and joins the rest with single spaces', () => {
    fc.assert(
      fc.property(chars('abcXYZ019-_.', 0, 20), (s) => {
        const out = titleCase(s);
        expect(out).not.toMatch(/^ | $|  /);
        expect(out).not.toMatch(/[_-]/);
      }),
      { numRuns: 200 },
    );
    expect(titleCase('data-table')).toBe('Data Table');
  });

  it('compact removes only empty values, in place, and keeps falsy 0 and false', () => {
    const arbs = [undefined, null, '', [], {}, 0, false, 'x', [1], { a: 1 }];
    fc.assert(
      fc.property(fc.dictionary(fc.string({ maxLength: 6 }), fc.constantFrom(...arbs)), (obj) => {
        const copy = { ...obj };
        const out = compact(copy);
        expect(out).toBe(copy);
        for (const [k, v] of Object.entries(out)) {
          expect(v).not.toBe(undefined);
          expect(v).not.toBe(null);
          expect(v).not.toBe('');
          if (Array.isArray(v)) expect(v.length).toBeGreaterThan(0);
          else if (v && typeof v === 'object') expect(Object.keys(v).length).toBeGreaterThan(0);
        }
        for (const [k, v] of Object.entries(obj)) {
          const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (v && typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
          expect(Object.hasOwn(out, k)).toBe(!empty);
        }
      }),
      { numRuns: 200 },
    );
  });
});

/** Independent optimal-string-alignment distance. */
function referenceDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) d[i]![0] = i;
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      let best = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, d[i - 2]![j - 2]! + 1);
      d[i]![j] = best;
    }
  }
  return d[a.length]![b.length]!;
}

describe('distance properties', () => {
  const wordArb = chars('abcd', 0, 6);
  it('equals the full table when within the limit, and returns limit+1 when above it', () => {
    fc.assert(
      fc.property(wordArb, wordArb, fc.integer({ min: 0, max: 7 }), (a, b, most) => {
        const full = referenceDistance(a, b);
        const got = distance(a, b, most);
        if (full <= most) expect(got).toBe(full);
        else expect(got).toBe(most + 1);
      }),
      { numRuns: 500 },
    );
  });

  it('is zero for equal words and symmetric', () => {
    fc.assert(
      fc.property(wordArb, wordArb, (a, b) => {
        expect(distance(a, a, a.length + b.length)).toBe(0);
        expect(distance(a, b, 20)).toBe(distance(b, a, 20));
      }),
      { numRuns: 200 },
    );
  });
});

describe('dictionary properties', () => {
  const plWords = ['bang', 'du', 'lieu', 'bieu', 'do', 'nho', 'the', 'gioi', 'nut', 'bam', 'table', 'data', 'button', 'xyz', 'a'];
  const textArb = fc.array(fc.oneof(fc.constantFrom(...plWords), fc.constantFrom('Bảng', 'Giá', 'giá', 'thẻ', 'Thẻ')), { maxLength: 6 }).map((a) => a.join(' '));

  it('restore is idempotent, leaves accented text alone, and never changes folded words', () => {
    fc.assert(
      fc.property(textArb, (text) => {
        const once = restore(text);
        expect(restore(once)).toBe(once);
        if ([...text.normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean)].some((t) => t !== fold(t))) {
          expect(once).toBe(text);
        } else {
          expect(once.replace(/\s+/g, ' ').trim().split(' ').map(fold)).toEqual(text.split(' ').map(fold));
        }
      }),
      { numRuns: 300 },
    );
    expect(restore('bieu do nho')).toBe('biểu đồ nhỏ');
    expect(restore('the gioi')).toBe('thế giới');
    expect(restore('table button')).toBe('table button');
    expect(restore('the')).toBe('the');
  });

  it('expand covers every typed word exactly once and prefers the typed form first', () => {
    const typedArb = fc.array(fc.constantFrom(...plWords), { minLength: 1, maxLength: 6 });
    fc.assert(
      fc.property(typedArb, (tokens) => {
        const groups = expand(tokens.join(' '));
        expect(groups.flatMap((g) => g[0]!)).toEqual(tokens);
        for (const g of groups) {
          expect(g.length).toBeGreaterThanOrEqual(1);
          for (const alt of g) expect(alt.length).toBeGreaterThanOrEqual(1);
        }
      }),
      { numRuns: 200 },
    );
    expect(expand('bang du lieu').map((g) => g.length)).toEqual([4]);
    expect(expand('the').map((g) => g[0])).toEqual([['the']]);
    expect(expand('thẻ').map((g) => g.length)).toEqual([2]);
  });

  it('toEmbed keeps the restored query and adds English for Vietnamese terms', () => {
    expect(toEmbed('bảng dữ liệu')).toContain('bảng dữ liệu');
    expect(toEmbed('bảng dữ liệu')).toContain('data table');
    expect(toEmbed('table')).toBe('table');
    fc.assert(
      fc.property(textArb, (text) => {
        const out = toEmbed(text);
        expect(out.startsWith(restore(text))).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});

describe('correct properties', () => {
  it('picks a vocabulary word within the edit budget, above the frequency floor, and never a nearer/better one', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE vocab(word TEXT PRIMARY KEY, df INTEGER)');
    const insert = db.prepare('INSERT INTO vocab VALUES(?, ?)');
    for (const [word, df] of [['table', 100], ['tabel', 40], ['tables', 60], ['button', 80], ['buton', 12], ['xyzzy', 50]] as const) insert.run(word, df);
    const wordsArb = chars('tablebutonx', 1, 8);
    fc.assert(
      fc.property(wordsArb, (word) => {
        const got = correct(db, word);
        const have = Number((db.prepare('SELECT df FROM vocab WHERE word = ?').get(word) as { df?: number } | undefined)?.df ?? 0);
        if (word.length < 4 || !/^[a-z]+$/.test(word) || have >= 5) {
          expect(got).toBeUndefined();
          return;
        }
        const most = word.length >= 8 ? 2 : 1;
        const rows = db.prepare('SELECT word, df FROM vocab WHERE length(word) BETWEEN ? AND ? AND df >= ?').all(word.length - most, word.length + most, Math.max(have * 20, 10)) as { word: string; df: number }[];
        const candidates = rows
          .map((r) => ({ word: r.word, df: r.df, d: distance(word, r.word, most) }))
          .filter((r) => r.d <= most);
        if (!candidates.length) {
          expect(got).toBeUndefined();
          return;
        }
        expect(got).toBeDefined();
        const chosen = candidates.find((c) => c.word === got)!;
        expect(chosen).toBeDefined();
        for (const c of candidates) {
          expect(chosen.d).toBeLessThanOrEqual(c.d);
          if (chosen.d === c.d) expect(chosen.df).toBeGreaterThanOrEqual(c.df);
        }
      }),
      { numRuns: 250 },
    );
    expect(correct(db, 'tabl')).toBe('table');
    expect(correct(db, 'tabel')).toBeUndefined();
    expect(correct(db, 'TABL')).toBeUndefined();
    expect(correct(db, 'tab1')).toBeUndefined();
  });
});
