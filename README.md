# frontend-sources-mcp

A catalog of frontend components, blocks, templates, fonts, icon sets, libraries and tools as normalized JSON, with fetch scripts that keep it current and an MCP server that lets an agent search and update it.

It reads 433 sources (`sources.json`) plus every registry in the [shadcn registry directory](https://ui.shadcn.com/r/registries.json). Only metadata and links are stored: no component source code, font files or images.

## Install

Needs Node 20 or later.

```sh
git clone git@github.com:ngosangns/frontend-sources-mcp.git
cd frontend-sources-mcp
npm ci          # installs and builds
npm test        # optional, no network needed
```

Claude Code (from inside the clone):

```sh
claude mcp add --scope user frontend-sources -- node "$PWD/dist/cli.js"
```

Other agents (Cursor, Codex, Windsurf, ...): add a stdio server with command `node` and the absolute path of `dist/cli.js`:

```json
{ "mcpServers": { "frontend-sources": { "command": "node", "args": ["/absolute/path/to/frontend-sources-mcp/dist/cli.js"] } } }
```

## Tools

| Tool | What it does | Example arguments |
|---|---|---|
| `search` | Text and filters (`kind`, `framework`, `source`, `licence`, `price`, `category`, `vietnamese`), paged | `{"text":"data table","framework":"solid 2","limit":5}` |
| `get` | One record in full | `{"id":"@magicui/magic-card"}` |
| `list_sources` | Sources with item counts; facets with counts | `{"text":"font"}` |
| `status` | Counts, age, failed sources, progress of an update | `{"limit":10}` |
| `update` | Fetches again: all, one source or one kind; reports added, changed, removed, failed | `{"source":"fontsource"}` |

Search needs all words to match, ignores Vietnamese accents (`bang du lieu` finds `bảng dữ liệu`) and puts name matches first. It returns short records (10 by default, 50 at most) and `nextOffset` for the next page. `framework` takes a major version: `solid 2` keeps only what accepts Solid 2 (or does not state a range). `source` also takes a registry name such as `@magicui`.

Names, descriptions and install commands come from third-party sites. Treat them as data, and read an install command before running it.

## Updating

Through MCP, call `update`. It runs in its own process: if it takes more than 20 seconds the call returns and `status` reports progress. From a shell:

```sh
npm run update                                   # everything, into your data folder
node dist/cli.js update --source google-fonts    # one source (or a registry: --source @magicui)
node dist/cli.js update --kind font              # one kind
npm run update:repo                              # write the repository's own data/ (to commit it)
```

- Data folder: `FRONTEND_SOURCES_DATA_DIR`, else `$XDG_DATA_HOME/frontend-sources-mcp`, else `~/.local/share/frontend-sources-mcp`. The server reads whichever of that folder and the shipped `data/` is newer.
- GitHub data uses `GITHUB_TOKEN` or your `gh` sign-in. Without either it works, but only the first 60 repositories per hour get stars and dates; the others keep what they had.
- A failed or half-empty fetch keeps the old records and marks them `stale`. One update runs at a time. An interrupted update resumes if run again within 6 hours.
- The data is written to new files first and swapped in by renaming `index.json`, after every record passes the schema.
- A second run sends conditional requests (ETag) and reuses unchanged answers. Measured: a full update from an empty cache took about 7 minutes (about 3,000 requests), the next one about 5; many sites offer no ETag and are read again. One source takes seconds.
- The server holds the whole catalog in memory (about 430 MB) and loads it in under a second.

## Data

`data/index.json` lists the files and the state of every fetch job. Records are split by kind (and into parts of at most 20 MB) because one file would be too large for git. Each file is a JSON array with one record per line, following [`schema/record.schema.json`](schema/record.schema.json):

- `id` (stable), `name`, `title`, `description`, `kind`, `source`, `category`, `tags`
- `frameworks`: name, version range when npm states one, and how it is known (`catalog`, `peer`, `inferred`)
- `attributes`: depends on the kind (dependencies; weights, styles, axes, subsets, Vietnamese; version, peers, stars)
- `images` and `links`: URLs only
- `licence`, `price`, `status`, `statusReason`, `fetchedAt`, `provenance`

A source's own record has `id` equal to `source`. `attributes.catalogNote` is the note from the original hand-written list, in Vietnamese. `fetchedAt` is when that content was fetched; an update that finds it unchanged keeps the value.

Choices that shape the data:

- Icons are listed by set. A registry that publishes single icons, logos or flags gets one `icon-set` record with the count and a few names.
- A registry that only mirrors other registries (names prefixed with the origin) is listed, but its items are not.
- Registry items marked as examples, internals or demos are skipped.
- Fontshare says Satoshi, General Sans, Switzer and Cabinet Grotesk have Vietnamese, but the font files lack the glyphs: they are recorded as `vietnamese: false`. Other Fontshare claims are passed on unchecked.
- Frameworks marked `inferred` are a guess from dependencies and file names (a `.tsx` file with no Solid hint counts as React).

## Adding a source

Add a line to `sources.json`:

```json
{"id":"my-lib","name":"My Lib","url":"https://mylib.dev","kind":"library","group":"headless","repo":"me/my-lib","npm":["my-lib"],"adapter":"component-list"}
```

then `node dist/cli.js update --repo --source my-lib`. `adapter` decides what is fetched besides the source's own record (page title, description and image; GitHub repository; npm package):

| adapter | items |
|---|---|
| `page` | none |
| `component-list` | components from `llms.txt` or the sitemap (set `list` to point at another index) |
| `shadcn-registry` | `<url>/r/registry.json` if the site is not in the directory (set `registry` to another `{name}` URL template) |
| `google-fonts`, `fontsource`, `fontshare`, `iconify` | that provider's feed |
| `google-font-family`, `fontshare-family` | the source is one family; facts come from the provider's feed |
| `registry-directory` | the shadcn directory and every registry in it |

`scripts/import-catalog.mjs` is how `sources.json` was first made from the Markdown list; running it again overwrites hand edits.

## Fetching rules

Public pages and feeds only, with User-Agent `frontend-sources-mcp/0.1`. `robots.txt` is obeyed, at most 2 requests run per host with a pause between them, and requests have time, size and total limits. A 401, 402, 403, repeated 429 or bot check marks the source `blocked`; nothing tries to get around it. URLs that lead to private addresses are refused.

## What the first fetch got

106,959 records, 82 MB of JSON in 19 files (2026-12-25). Description: 90.5%; framework: 81.9%; image: 0.7% (registry items rarely have one; 371 of the 433 source records do).

| Kind | Records |
|---|---|
| component | 69,875 |
| block | 25,100 |
| font | 4,485 |
| util | 1,911 |
| other | 1,620 |
| theme | 1,469 |
| registry | 767 |
| hook | 538 |
| template | 537 |
| icon-set | 333 |
| library | 175 |
| tool | 96 |
| layout | 27 |
| font-provider | 11 |
| inspiration | 9 |
| skill | 6 |

Of the 433 sources: 75 gave items, 348 have only their own record (most have nothing to list: tools, single libraries, sites), 4 were blocked and 6 could not be read.

| Source not read | Why |
|---|---|
| Modern UI | no URL in the catalog |
| dotUI | page: HTTP 402 from dotui.org |
| Tailus UI | no URL in the catalog |
| Shadcnblocks | page: www.shadcnblocks.com keeps answering 429 |
| Pines | page: self-signed certificate |
| Tailspark | no URL in the catalog |
| Windstatic | no URL in the catalog |
| Coolors | page: bot check at coolors.co |
| Tails | page: self-signed certificate |
| same.new | page: HTTP 429 from same.new |

Sources that should list components but gave none (no `llms.txt`, sitemap, registry or docs folder that the adapters recognise, or refused): shadcn-solid, shoogle, 21st.dev, ReUI, Looseleaf, RetroUI, Neobrutalism, Prestige UI, Kobra, OrganUI, mapcn, Cui Cui, seraui, shadcn/studio, shadcn-admin, Inspira UI, Radix Primitives, Headless UI, Melt UI, Floating UI, Semi Design, Tamagui, Tremor, Astryx, Carbon, SakaniUI, BoardUI, AffectUI, ag-ui, Magentic UI, PrimeVue, Varlet, Vuestic, Arco Design Vue, una-ui, Buefy, Tailwind Plus, Konsta UI, Tailblocks, Bulma, UIkit, Pico.css, Tachyons, VS Code Elements, LayUI, 98.css, MVP.css, UIverse, Atlassian Design System, Vant, Framework7.

Of the 713 registries in the shadcn directory, 601 were read. The others: 46 refused by robots.txt, 35 no index file (404), 13 refused (401/402/403/429), 13 host unreachable or bad certificate, 5 other.

## Licence

MIT for the code. The data belongs to its sources. See [LICENSE](LICENSE).
