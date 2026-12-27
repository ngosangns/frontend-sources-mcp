// The query syntax of `search`: words, "a phrase", OR, -exclude, ( ), prefix*, field:value.
// This only reads the text; search.ts turns the tree into SQL with every value bound.
import { fold } from './text.js';

export const FIELDS = ['name', 'tag', 'desc', 'dep', 'licence', 'source', 'framework', 'kind', 'category', 'look'] as const;
export type Field = (typeof FIELDS)[number];
const ALIASES: Record<string, Field> = { title: 'name', tags: 'tag', description: 'desc', dependency: 'dep', license: 'licence', stylekit: 'look' };

export interface Term {
  type: 'term';
  /** As typed, lower case, accents kept. */
  raw: string;
  field?: Field;
  phrase?: boolean;
  prefix?: boolean;
}
export type Node = Term | { type: 'and' | 'or'; items: Node[] } | { type: 'not'; item: Node };

/** A mistake in the query text; the message says which, for the caller to fix. */
export class QueryError extends Error {}

const MAX_TERMS = 32;
const MAX_DEPTH = 8;

type Token = { t: '(' | ')' | '-' | 'OR' } | { t: 'term'; term: Term };

function tokenize(text: string): Token[] {
  const out: Token[] = [];
  const s = text.normalize('NFC').replace(/[“”]/g, '"');
  const quoted = (at: number) => {
    const end = s.indexOf('"', at + 1);
    if (end < 0) throw new QueryError(`unclosed quote at "${s.slice(at, at + 20)}"`);
    return { value: s.slice(at + 1, end), next: end + 1 };
  };
  let terms = 0;
  const push = (term: Term) => {
    term.raw = term.raw.toLowerCase().replace(/\s+/g, ' ').trim();
    if (++terms > MAX_TERMS) throw new QueryError(`too many words: at most ${MAX_TERMS}`);
    out.push({ t: 'term', term });
  };
  for (let i = 0; i < s.length; ) {
    const c = s[i]!;
    if (/\s/.test(c)) i++;
    else if (c === '(' || c === ')') out.push({ t: c }), i++;
    else if (c === '-') {
      // A dash on its own is punctuation; against a word it excludes it.
      if (/[^\s-)]/.test(s[i + 1] ?? '')) out.push({ t: '-' });
      i++;
    } else if (c === '"') {
      const q = quoted(i);
      if (!q.value.trim()) throw new QueryError('empty quotes ""');
      push({ type: 'term', raw: q.value, phrase: true });
      i = q.next;
    } else {
      let word = /^[^\s()"]+/.exec(s.slice(i))![0];
      i += word.length;
      if (word === 'OR' || word === '|') {
        out.push({ t: 'OR' });
        continue;
      }
      if (word === 'AND' || word === '&') continue;
      if (word === 'NOT') {
        out.push({ t: '-' });
        continue;
      }
      let field: Field | undefined;
      let phrase = false;
      const named = /^([a-z]+):(?!\/\/)(.*)$/i.exec(word);
      if (named) {
        const key = named[1]!.toLowerCase();
        field = ALIASES[key] ?? FIELDS.find((f) => f === key);
        if (!field) throw new QueryError(`unknown field "${named[1]}:". Fields: ${FIELDS.join(', ')}. To search the text itself, quote it: "${word}"`);
        word = named[2]!;
        if (!word && s[i] === '"') {
          const q = quoted(i);
          word = q.value;
          phrase = true;
          i = q.next;
        }
        if (!word.trim()) throw new QueryError(`"${named[1]}:" has no value`);
      }
      let prefix = false;
      if (word.includes('*')) {
        if (!/^[^*]+\*$/.test(word)) throw new QueryError(`"*" only works at the end of a word: "${word}"`);
        word = word.slice(0, -1);
        if (fold(word).replace(/[^a-z0-9]/g, '').length < 2) throw new QueryError(`"${word}*" needs at least 2 letters before "*"`);
        prefix = true;
      }
      push({ type: 'term', raw: word, field, phrase: phrase || undefined, prefix: prefix || undefined });
    }
  }
  return out;
}

/** The tree of a query; undefined when there is nothing to look for. */
export function parseQuery(text: string): Node | undefined {
  const tokens = tokenize(text);
  let at = 0;
  const unary = (depth: number): Node => {
    const token = tokens[at++];
    if (!token) throw new QueryError('the query ends where a word is expected');
    if (token.t === 'term') return token.term;
    if (token.t === '-') {
      if (tokens[at]?.t === '-') throw new QueryError('two exclusions in a row');
      return { type: 'not', item: unary(depth) };
    }
    if (token.t === '(') {
      if (depth >= MAX_DEPTH) throw new QueryError('too many nested parentheses');
      if (tokens[at]?.t === ')') throw new QueryError('empty parentheses ()');
      const inner = or(depth + 1);
      if (tokens[at++]?.t !== ')') throw new QueryError('missing ")"');
      return inner;
    }
    throw new QueryError(token.t === 'OR' ? '"OR" needs a word on both sides' : 'unexpected ")"');
  };
  const and = (depth: number): Node => {
    const items = [unary(depth)];
    while (tokens[at] && tokens[at]!.t !== 'OR' && tokens[at]!.t !== ')') items.push(unary(depth));
    return items.length > 1 ? { type: 'and', items } : items[0]!;
  };
  const or = (depth: number): Node => {
    const items = [and(depth)];
    while (tokens[at]?.t === 'OR') {
      at++;
      if (!tokens[at]) throw new QueryError('"OR" needs a word on both sides');
      items.push(and(depth));
    }
    return items.length > 1 ? { type: 'or', items } : items[0]!;
  };
  if (!tokens.length) return undefined;
  const tree = or(0);
  if (at < tokens.length) throw new QueryError('unexpected ")"');
  return tree;
}

/** The top-level parts that all have to hold. */
export const conjuncts = (node: Node | undefined): Node[] => (!node ? [] : node.type === 'and' ? node.items.flatMap(conjuncts) : [node]);

/** The words that say what is wanted, for meaning search: without exclusions and field:value terms. */
export function meantText(node: Node | undefined): string {
  if (!node || node.type === 'not') return '';
  if (node.type === 'term') return node.field ? '' : node.raw;
  return node.items.map(meantText).filter(Boolean).join(' ');
}
