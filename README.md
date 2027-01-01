# Live Concerts — Stremio Catalog Addon

A **100% free, zero-API-key, metadata-only Stremio catalog addon** (v2.0.0) that adds a dedicated **Concerts** category next to **Movies** and **Series** in Stremio, featuring two browsable catalogs:

- **Popular - Concerts** — ranked by popularity-weighted Bayesian IMDb score
- **Newest - Concerts** — sorted by release year descending (then popularity score)

Streams are **not** provided by this addon — every catalog item keeps `type: "movie"` and its real IMDb ID (`tt...`), so Stremio automatically opens full movie details from **Cinemeta** and fetches streams from your existing addons (**Comet**, **Torrentio**, **MediaFusion**, etc.).

## Install

- **Addon landing page:** https://diogormsf.github.io/stremio-live-concerts/
- **Manifest URL:** `https://diogormsf.github.io/stremio-live-concerts/manifest.json`
- **Direct install (Desktop / Mobile):** `stremio://diogormsf.github.io/stremio-live-concerts/manifest.json`

To install manually in Stremio:
1. Open Stremio → **Addons**.
2. Paste `https://diogormsf.github.io/stremio-live-concerts/manifest.json` into the search/addon URL bar.
3. Click **Install**.

> **Upgrading from v1.x?** Remove the old **Live Concerts** addon and re-add the same manifest URL so Stremio picks up the new top-level **Concerts** category and **Popular / Newest** catalogs.

## How It Works (Zero Cost, Zero API Keys, Fully Automated)

The pipeline is written in **strict TypeScript** (Node.js 22+, zero runtime dependencies) and runs automatically every Sunday at `04:00 UTC` via GitHub Actions, publishing static JSON endpoints to GitHub Pages (HTTPS + `Access-Control-Allow-Origin: *` out of the box):

1. **Wikipedia MediaWiki API** (`src/sources/wikipedia.ts`) — collects pages from concert film, 3D concert film, music festival documentary, live video album (1970s–2020s), and MTV Unplugged categories (excluding stand-up comedy specials), resolves Wikidata QIDs, and extracts direct IMDb links for pages whose Wikidata item lacks `P345`.
2. **Wikidata SPARQL & API** (`src/sources/wikidata.ts`) — gathers concert films (`Q430525`), video albums (`Q10590726`), and films about concerts/music festivals (`Q182832` / `Q868557`), filters out stand-up comedy, pure biopics, and video compilations, and enriches genres via a two-tier performer/subject traversal (`P136`, `P175 -> P136`, `P921 -> P136`, with `P161 -> P136` fallback).
3. **IMDb Non-Commercial Datasets** (`src/sources/imdb.ts`) — streams `title.ratings.tsv.gz` and `title.basics.tsv.gz` using `zlib` + `readline` to validate all candidates **and** automatically discover additional high-confidence live concert films missing from Wikipedia/Wikidata.
4. **Cinemeta Verification** (`src/sources/cinemeta.ts`) — verifies every entry against `v3-cinemeta.strem.io` so every poster renders cleanly and works with Comet and other stream addons.

### Genre & Decade Filters

Inside Stremio's **Discover → Concerts → Popular / Newest**, you can filter by genre (`Rock`, `Pop`, `Metal`, `Hip-Hop`, `Electronic`, `Jazz`, `Classical`, `Country`, `Festival`) or decade (`2020s`, `2010s`, `2000s`, `1990s`, `1980s`, `1970s`, `Classic`).

## Project Structure

```text
src/
  config.ts              Constants, URLs, categories, regexes, genre rules
  types.ts               Strict TypeScript types & Stremio schemas
  utils/
    http.ts              fetchWithRetry, chunking, concurrency pool
    text.ts              Year/text/poster/decade helpers
  sources/
    wikipedia.ts         Category crawler, QID resolver, IMDb extlink fallback
    wikidata.ts          SPARQL discovery, wbgetentities, 2-tier genre enricher
    imdb.ts              Streaming TSV validator & live concert discovery
    cinemeta.ts          Concurrent Cinemeta verifier
  catalog/
    classify.ts          Music genre & decade classifier
    rank.ts              Popular (Bayesian) & Newest ranking
    emit.ts              Static Stremio manifest, catalogs, stats, & web copy
  cli/
    build.ts             Catalog build orchestrator
    validate.ts          Schema, uniqueness, & local HTTP+CORS validator
    generate-logo.ts     Pure-Node 256x256 PNG logo generator
web/
  index.html             Landing page markup
  styles.css             Responsive high-contrast dark theme
  app.ts                 Typed browser preview (Popular/Newest, filters, copy)
```

## Local Development

```bash
npm install
npm run typecheck
npm run compile

# Build the static addon into dist/ (caches IMDb datasets in .cache/)
node build/cli/build.js --cache-dir .cache --base-url http://127.0.0.1:8080 --out-dir dist

# Validate manifest.json, all catalog JSON pages, uniqueness, and CORS serving
npm run validate

# Preview locally
npx serve dist  # or: python3 -m http.server 8080 --directory dist
```

## License

MIT
