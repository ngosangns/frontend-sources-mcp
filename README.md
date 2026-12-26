# frontend-sources-mcp

A catalog of frontend components, blocks, templates, fonts, icon sets, libraries and tools as normalized JSON, with fetch scripts that keep it current and an MCP server that lets an agent search and update it.

It reads 434 sources (`sources.json`) plus every registry in the [shadcn registry directory](https://ui.shadcn.com/r/registries.json). Only metadata and links are stored: no component source code, font files or images.

## Install

Needs Node 22.13 or later (it uses `node:sqlite`).

```sh
git clone https://github.com/ngosangns/frontend-sources-mcp.git
cd frontend-sources-mcp
npm ci          # installs and builds
npm test        # optional, no network needed
node dist/cli.js semantic install   # optional: search by meaning, see below
```

Claude Code (from inside the clone):

```sh
claude mcp add --scope user frontend-sources -- node "$PWD/dist/cli.js"
```

Other agents (Cursor, Codex, Windsurf, ...): add a stdio server with command `node` and the absolute path of `dist/cli.js`:

```json
{ "mcpServers": { "frontend-sources": { "command": "node", "args": ["/absolute/path/to/frontend-sources-mcp/dist/cli.js"] } } }
```

Every agent at once, with [synca](https://github.com/ngosangns/synca):

```sh
synca mcp add frontend-sources --transport stdio --command "node /absolute/path/dist/cli.js" --scope user
```

## Skill: swap a project's own UI for external sources

[`skills/swap-internal-ui`](skills/swap-internal-ui/SKILL.md) tells an agent to list every component, layout, hook, style, font and icon a project wrote itself (`scripts/scan.mjs`, no dependencies, reads only), look for replacements here, try several options in the project, show them, and the combinations that go well together, with pictures on a local page where you choose and submit (`scripts/choose.mjs`, no dependencies), and only then swap them in small checked steps. Install it for every agent with [synca](https://github.com/ngosangns/synca):

```sh
synca skills install ngosangns/frontend-sources-mcp@swap-internal-ui --scope user
```

## Tools

| Tool | What it does | Example arguments |
|---|---|---|
| `search` | Words and meaning, a query syntax, filters, sorting, facets, similar records, paged: see [Searching](#searching) | `{"query":"data table","framework":"solid 2","limit":5}` |
| `get` | Records in full | `{"ids":["@magicui/magic-card","@magicui/border-beam"]}` |
| `list_sources` | Sources with item counts; facets with counts | `{"text":"font"}` |
| `status` | Counts, age, failed sources, progress of an update | `{"limit":10}` |
| `update` | Fetches again: all, one source or one kind; reports added, changed, removed, failed | `{"source":"fontsource"}` |

A tool refuses an argument it does not have. `search` returns short records (10 by default, 50 at most) and `nextOffset` for the next page. In a result, `url` is a page for people, `registry` the raw registry JSON, `image` the item's own picture and `sourceImage` the picture of its registry or source when it has none of its own (it does not show the item).

## Searching

A plain query needs all its words, ignores Vietnamese accents, also looks up common Vietnamese UI terms in English (`bang du lieu` finds data tables; the list is in `src/dictionary.ts`) and puts name matches first. Vietnamese typed without accents gets them back when a term is recognised (`bieu do nho` → `biểu đồ nhỏ`), and what is embedded for a Vietnamese query includes the English of its terms. With [meaning search](#meaning-search) installed, records that mean the same thing are merged in: `bảng có thể kéo thả cột` or `text that types itself` work. A record that is far from the query in meaning is not shown, even if it has some of the words, so an answer can be short or empty.

| Syntax | Example | Meaning |
|---|---|---|
| phrase | `"draggable columns"` | these words, in this order |
| `OR` | `tooltip OR popover` | either |
| `-` | `table -dep:framer-motion` | leave out (matches the start of a word) |
| `( )` | `(table OR grid) sortable` | grouping |
| `*` | `drag*` | a word starting with |
| `field:value` | `name:"data table"`, `tag:form`, `desc:hover`, `dep:motion`, `licence:mit`, `source:@magicui`, `framework:"solid 2"`, `kind:block`, `category:marketing` | only in that field |

A mistake is named (`Bad query: missing ")"`). To search text that looks like syntax, quote it.

| Argument | Example | Notes |
|---|---|---|
| `kind`, `framework`, `source`, `licence`, `category` | `{"kind":["block","component"],"framework":["react","-vue"]}` | one value or a list; `-` excludes. `solid 2` keeps what accepts Solid 2 (or states no range) |
| `dependency` | `{"query":"pricing","dependency":["-framer-motion","-motion"]}` | npm package used, or avoided. Items that list no dependencies are not excluded |
| `price`, `vietnamese` | `{"vietnamese":true,"kind":"font"}` | |
| `hasImage`, `hasPage` | `{"query":"hero","hasImage":true}` | a picture of its own, a page for people |
| `minStars`, `updatedSince` | `{"minStars":1000,"updatedSince":"2026-01-01"}` | items take the stars and date of their registry or source; unknown ones are left out |
| `weight`, `style`, `axis` | `{"weight":[400,800],"style":"italic","axis":"opsz"}` | fonts that have all of these |
| `sort` | `{"query":"table","sort":"stars"}` | `relevance` (default), `stars`, `updated`, `name` |
| `facets` | `{"query":"table","facets":true}` | counts by kind, framework, source and licence, to narrow down |
| `similar` | `{"similar":"@magicui/magic-card"}` | records like this one |
| `group` | `{"query":"pricing","group":true}` | copies from mirrored registries (same name and description) become one, with `alsoIn` |
| `mode` | `{"query":"thẻ giá","mode":"meaning"}` | `both` (default), `text`, `meaning` |

`get` takes `{"id":...}` or up to ten `{"ids":[...]}` to compare.

When nothing has all the words, the answer carries `loosened`: spelling is corrected (`tootip`), filler words are dropped, synonyms tried, and results are ordered by how much of the query they have, each with the words it is `missing`. A result marked `"match":"meaning"` does not have all the words.

## Meaning search

Optional, and local: nothing is sent anywhere. It needs the two optional packages (`npm ci` installs them, about 290 MB) and a model that is not in this repository:

```sh
node dist/cli.js semantic install   # downloads about 220 MB, then embeds every record (once, about 50 minutes on a recent laptop)
node dist/cli.js semantic embed     # only what is new or changed; an update does this itself
```

The model is [EmbeddingGemma 300M](https://ai.google.dev/gemma/docs/embeddinggemma) by Google, 4-bit ONNX from [onnx-community](https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX), pinned by revision and SHA-256. It is under the [Gemma Terms of Use](https://ai.google.dev/gemma/terms): free to use, with a prohibited-use policy, not an open-source licence. Files are in `<data folder>/models/` and `<data folder>/vectors/`.

The server loads no model at start. The first search with words starts a child process that holds it, and it ends after 5 quiet minutes. Without the model, the packages or the vectors, or if loading fails, search answers from the words alone and says so (`semantic`). `status` shows how many records have vectors. `FRONTEND_SOURCES_SEMANTIC=off` turns it off.

## Measuring search

`test/search/tasks.json` holds 55 searches an agent might make, each with a test of which records answer it, and `test/search/heldout.json` 30 more, written before any search was run on them. `npm run eval -- --verbose` (add `--set heldout`, `--mode text|meaning|both`) counts how many have one in the top 10.

| | 55 tasks (weights and floor set on these) | 30 held-out tasks |
|---|---|---|
| `text` | 46 | 23 |
| `meaning` | 51 | 27 |
| `both` (default) | 52, mean reciprocal rank 0.84 | 28, mean reciprocal rank 0.92 |

Before the floor, accent restoring and the added dictionary terms, `both` found 27 of the held-out 30 (rank 0.78), `text` 19 and `meaning` 24. The dictionary terms were added after those tasks were written, by the same author, so read the gain as somewhat optimistic. Before the query syntax and meaning search, 29 of the 55 were found.

The model was picked on a 16,000-record sample: EmbeddingGemma 300M found 50, multilingual-e5-small (MIT) 42, paraphrase-multilingual-MiniLM-L12-v2 (Apache-2.0) 39. The merge weights and the floor were then set on the 55 tasks.

On a recent laptop: a plain search takes 110 to 180 ms; a long one that has to be loosened 300 to 450 ms; the first search with meaning about 2 s (it loads the model). Grouping copies (`group`) did not change the count, so it is off by default.

Names, descriptions and install commands come from third-party sites. Treat them as data, and read an install command before running it.

## Updating

Through MCP, call `update`. It runs in its own process: if it takes more than 20 seconds the call returns and `status` reports progress. From a shell:

```sh
npm run update                                   # everything, into your data folder
node dist/cli.js update --source google-fonts    # one source (or a registry: --source @magicui)
node dist/cli.js update --kind font              # one kind
node dist/cli.js images --repo --minutes 60      # only look up missing item pages and pictures
npm run update:repo                              # write the repository's own data/ (to commit it)
```

- Data folder: `FRONTEND_SOURCES_DATA_DIR`, else `$XDG_DATA_HOME/frontend-sources-mcp`, else `~/.local/share/frontend-sources-mcp`. The server reads whichever of that folder and the shipped `data/` is newer.
- GitHub data uses `GITHUB_TOKEN` or your `gh` sign-in. Without either it works, but only the first 60 repositories per hour get stars and dates; the others keep what they had.
- A failed or half-empty fetch keeps the old records and marks them `stale`. One update runs at a time. An interrupted update resumes if run again within 6 hours.
- The data is written to new files first and swapped in by renaming `index.json`, after every record passes the schema.
- A second run sends conditional requests (ETag) and reuses unchanged answers. Measured: a full update from an empty cache took about 7 minutes (about 3,000 requests), the next one about 5; many sites offer no ETag and are read again. One source takes seconds.
- The server does not load the JSON. It searches a SQLite file built from it in `<data folder>/search/` (about 290 MB), named after a hash of the data, so it is rebuilt only when the data changes (3 s, in a short-lived process, shared by servers that start together). An idle server uses about 50 MB. While meaning search is in use it holds about 230 MB and its model process about 360 MB; both are given back after 5 quiet minutes. On disk: packages 290 MB, model 220 MB, vectors 115 MB.

## Pages and pictures of items

Registry feeds rarely link a page or a picture. An update looks them up: the site's sitemap and homepage links give each item's page, and the `og:image` of that page is the item's picture, unless several pages share it (then it is the site's, and is not put on items). Answers are kept in `data/pages.json`, so later updates only ask about new items; delete an entry to ask again. The lookup stops after `FRONTEND_SOURCES_IMAGE_MINUTES` (default 60) and continues next time. Fonts link their specimen page instead.

## Data

`data/index.json` lists the files and the state of every fetch job. Records are split by kind (and into parts of at most 20 MB) because one file would be too large for git. Each file is a JSON array with one record per line, following [`schema/record.schema.json`](schema/record.schema.json):

- `id` (stable), `name`, `title`, `description`, `kind`, `source`, `category`, `tags`
- `frameworks`: name, version range when npm states one, and how it is known (`catalog`, `peer`, `inferred`)
- `attributes`: depends on the kind (dependencies; weights, styles, axes, subsets, Vietnamese; version, peers, stars)
- `images` and `links`: URLs only. `links.page` is for people, `links.registryItem` is raw JSON. `sourceImage` is added by the server and is not in the files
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
| `component-list` | components from `llms.txt`, the sitemap or the repository's docs folder. `list` points at another index; with `match` (a regex on link URLs, its groups forming the name) any HTML page or sitemap works (or a repository's file list, `https://api.github.com/repos/<owner>/<repo>/git/trees/HEAD?recursive=1`), `skip` drops names and `image` gives the share-image pattern |
| `shadcn-registry` | `<url>/r/registry.json` if the site is not in the directory (set `registry` to another `{name}` URL template) |
| `google-fonts`, `fontsource`, `fontshare`, `iconify` | that provider's feed |
| `google-font-family`, `fontshare-family` | the source is one family; facts come from the provider's feed |
| `registry-directory` | the shadcn directory and every registry in it |

`scripts/import-catalog.mjs` is how `sources.json` was first made from the Markdown list; running it again overwrites hand edits.

## Fetching rules

Public pages and feeds only, with User-Agent `frontend-sources-mcp/0.1`. `robots.txt` is obeyed, at most 2 requests run per host with a pause between them, and requests have time, size and total limits. A 401, 402, 403, repeated 429 or bot check marks the source `blocked`; nothing tries to get around it. URLs that lead to private addresses are refused.

## What the data holds

121,312 records, 95 MB of JSON in 21 files (2026-12-26). Description: 80.7%; framework: 84.0%; an image of its own: 29.3%; only the image of its source (`sourceImage`): 62.9%. 34,852 of 99,718 registry items have a human page.

| Kind | Records | Own image | Source image only |
|---|---|---|---|
| component | 83,990 | 35.6% | 55.6% |
| block | 25,276 | 16.0% | 79.5% |
| font | 4,485 | 0.1% | 99.0% |
| util | 1,912 | 5.7% | 83.2% |
| other | 1,620 | 6.2% | 79.4% |
| theme | 1,528 | 1.2% | 89.0% |
| registry | 768 | 79.8% | 0.0% |
| hook | 539 | 40.3% | 48.1% |
| template | 537 | 3.4% | 95.7% |
| icon-set | 333 | 92.5% | 6.3% |
| library | 175 | 96.6% | 0.0% |
| tool | 96 | 91.7% | 0.0% |
| layout | 27 | 96.3% | 0.0% |
| font-provider | 11 | 81.8% | 0.0% |
| inspiration | 9 | 88.9% | 0.0% |
| skill | 6 | 100.0% | 0.0% |

Of the 434 sources: 108 gave items, 316 have only their own record (most have nothing to list: tools, single libraries, sites), 4 were blocked and 6 could not be read.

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

Sources that should list components but gave none (no list the adapters recognise, or refused): AffectUI, ag-ui, Astryx, Atlassian Design System, BoardUI, dotUI, Kobra, Looseleaf, Magentic UI, mapcn, Modern UI, MVP.css, OrganUI, Pines, Prestige UI, SakaniUI, shadcn-admin, shadcn/studio, Shadcnblocks, shoogle, Tailblocks, Tailus UI, Tailwind Plus, UIverse.

Of the 713 registries in the shadcn directory, 601 were read. The others: 46 refused by robots.txt, 35 no index file (404), 13 refused (401/402/403/429), 13 host unreachable or bad certificate, 5 other.

## Licence

MIT for the code: see [LICENSE](LICENSE). Names, descriptions and links in `data/` belong to their sources and keep their own licences. The meaning-search model is not part of this repository: it is downloaded separately, under the [Gemma Terms of Use](https://ai.google.dev/gemma/terms).
