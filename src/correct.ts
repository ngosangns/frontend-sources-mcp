// Spelling and synonyms, used only when nothing has all the words of a query.
import type { DatabaseSync } from 'node:sqlite';

export const STOPWORDS = new Set(('a an the of for to from with and or in on at by is are be it its as that this which when while after before into your my some ' +
  'several only up can i me we want need component components ' +
  // Vietnamese filler words, without accents.
  'co the cho khi bang cach nhu dang mot cac cua va voi trong de duoc la len xuong kieu').split(' '));

/** Words that sources use for one another. */
const SYNONYMS = [
  ['dropdown', 'select', 'menu'], ['modal', 'dialog', 'popup'], ['toast', 'notification', 'snackbar'], ['loader', 'spinner', 'loading'],
  ['carousel', 'slider'], ['navbar', 'navigation', 'header'], ['toggle', 'switch'], ['picker', 'selector'], ['collapse', 'collapsible', 'shrink'],
  ['image', 'picture', 'photo'], ['endless', 'infinite'], ['company', 'brand'], ['typing', 'typewriter'], ['animated', 'animation', 'motion'],
  ['choose', 'select', 'pick'], ['chart', 'graph'], ['login', 'signin'], ['signup', 'register'], ['tabs', 'tab'],
];

export const synonyms = (word: string): string[][] =>
  [...new Set(SYNONYMS.filter((s) => s.includes(word)).flat())].filter((w) => w !== word).map((w) => [w]);

/** Edits (insert, delete, change, swap) between two words, or `most + 1` when there are more. */
export function distance(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let before: number[] = [], row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2]! + 1);
      next[j] = d;
      best = Math.min(best, d);
    }
    if (best > most) return most + 1;
    before = row;
    row = next;
  }
  const result = row[b.length]!;
  return result > most ? most + 1 : result;
}

/** A much more common word one or two edits away from a word the catalog hardly knows. */
export function correct(db: DatabaseSync, word: string): string | undefined {
  if (word.length < 4 || !/^[a-z]+$/.test(word)) return undefined;
  const have = Number(db.prepare('SELECT df FROM vocab WHERE word = ?').get(word)?.df ?? 0);
  if (have >= 5) return undefined;
  const most = word.length >= 8 ? 2 : 1;
  const rows = db.prepare('SELECT word, df FROM vocab WHERE length(word) BETWEEN ? AND ? AND df >= ?').all(word.length - most, word.length + most, Math.max(have * 20, 10));
  let best: { word: string; d: number; df: number } | undefined;
  for (const row of rows) {
    const d = distance(word, String(row.word), most);
    if (d > most) continue;
    const df = Number(row.df);
    if (!best || d < best.d || (d === best.d && df > best.df)) best = { word: String(row.word), d, df };
  }
  return best?.word;
}
