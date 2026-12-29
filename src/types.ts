import type { Style } from './styles.js';
import type { Use } from './uses.js';

export const KINDS = [
  'registry', 'component', 'block', 'template', 'layout', 'hook', 'theme', 'util', 'font', 'font-provider',
  'icon-set', 'library', 'tool', 'skill', 'motion', 'graphic', 'inspiration', 'other',
] as const;
export type Kind = (typeof KINDS)[number];

export const STATUSES = ['ok', 'stale', 'blocked', 'error'] as const;
export type Status = (typeof STATUSES)[number];
export const PRICES = ['free', 'freemium', 'paid'] as const;
export type Price = (typeof PRICES)[number];

export const OFFER_TYPES = ['docs', 'mcp', 'skill', 'cli', 'tokens', 'theme-tool', 'figma', 'api', 'ide'] as const;
export type OfferType = (typeof OFFER_TYPES)[number];
export const ACCESS = ['open', 'login', 'paid'] as const;

/** Something a provider has besides its items. A link and facts about it, never its text. */
export interface Offer {
  type: OfferType;
  url: string;
  access: (typeof ACCESS)[number];
  /** Size of a docs feed, to judge before reading it. */
  bytes?: number;
  /** npm package of a CLI or a local MCP server. */
  package?: string;
  /** Commit a skill was looked at; its url points at that commit. */
  ref?: string;
  /** Our own words. */
  note?: string;
  checked?: string;
  via?: 'probe' | 'hand';
}

export interface Framework { name: string; range?: string; via?: 'catalog' | 'peer' | 'inferred' }
export interface Image { url: string; type: 'og' | 'preview' | 'social' | 'sample' }
export interface Links { page?: string; docs?: string; repo?: string; registryItem?: string; install?: string; npm?: string; css?: string }

export interface CatalogRecord {
  id: string;
  name: string;
  title?: string;
  description?: string;
  kind: Kind;
  /** Id of the entry in sources.json the record belongs to. */
  source: string;
  category?: string;
  tags?: string[];
  /** Looks this record has, inherited from its source or registry. */
  styles?: Style[];
  /** What a tool is for. */
  does?: Use[];
  /** On the record of a source or registry only. */
  offers?: Offer[];
  frameworks?: Framework[];
  attributes?: Record<string, unknown>;
  images?: Image[];
  links: Links;
  licence?: string;
  price?: Price;
  status: Status;
  statusReason?: string;
  fetchedAt: string;
  provenance: { adapter: string; job: string; url?: string };
}

export interface CollectionPart {
  /** Regex on repository file paths; capture group 1 forms the item key. */
  match: string;
  /** Metadata file shape. */
  meta: 'json' | 'frontmatter';
  /** Kind of the records this part makes. */
  kind: Kind;
  /** Licence when neither the folder's LICENSE file nor the source states one. */
  licence?: string;
  /** With json: a property holding an object map of name -> metadata; one item per entry. */
  itemsKey?: string;
  /** With itemsKey: item kinds that differ from `kind`, by item key. */
  keyKinds?: Record<string, Kind>;
  /** With itemsKey: install command template, `{name}` being the item key. */
  install?: string;
  /** With itemsKey: repository folder the entries' `files` paths are relative to. */
  filesBase?: string;
}

export interface CatalogSection {
  /** Regex on a level-2 heading of the Markdown catalog. */
  match: string;
  kind: Kind;
  price?: Price;
}

export type Adapter =
  | 'registry-directory' | 'shadcn-registry' | 'component-list' | 'github-collection' | 'markdown-catalog'
  | 'google-fonts' | 'google-font-family' | 'fontsource' | 'fontshare' | 'fontshare-family' | 'bunny-fonts' | 'iconify'
  | 'llms-components' | 'page';

export interface Source {
  id: string;
  name: string;
  url?: string;
  kind: Kind;
  group: string;
  adapter: Adapter;
  repo?: string;
  npm?: string[];
  frameworks?: Framework[];
  licence?: string;
  price?: Price;
  /** Looks this source has, inherited by the items it publishes. */
  styles?: Style[];
  /** What it is for, from the closed list in uses.ts. */
  does?: Use[];
  /** With adapter `component-list` and `match`: kind of the items, if they are no components. */
  itemKind?: Kind;
  /** Note from the hand-written catalog (Vietnamese). */
  note?: string;
  /** Vietnamese support as checked in the catalog (fonts). */
  vietnamese?: boolean;
  /** Overrides for adapters: a registry URL template with {name}, or a page that lists components. */
  registry?: string;
  list?: string;
  /** With `list`: which links on that page are components. Capture groups form the name. */
  match?: string;
  /** Names to leave out (guides that look like components). */
  skip?: string;
  /** Pattern of each component's share image, {1} {2} being the capture groups of `match`. */
  image?: string;
  /** With adapter `github-collection`: which metadata files in `list` make items, how to read them and their kind. */
  parts?: CollectionPart[];
  /** With adapter `markdown-catalog`: the item sections of the Markdown file at `list`. */
  sections?: CatalogSection[];
}

export interface Index {
  schemaVersion: 1;
  generatedAt: string;
  counts: Record<string, number>;
  total: number;
  files: { path: string; sha256: string; count: number; bytes: number }[];
  jobs: Record<string, JobState>;
}

export interface JobState {
  source: string;
  status: Status;
  reason?: string;
  fetchedAt: string;
  count: number;
}
