# Live Concerts — Stremio Catalog Addon

A **100% free, zero-API-key, metadata-only Stremio catalog addon** (v2.1.0) that adds a dedicated **Concerts** category next to **Movies** and **Series** in Stremio, featuring three browsable catalogs:

- **Popular - Concerts** — ranked by popularity-weighted Bayesian IMDb score
- **Newest - Concerts** — sorted by original release year descending (then popularity score)
- **Dolby Atmos 5.1 - Concerts** — *only* concerts with detected **DD+ / E-AC-3 Atmos 5.1** releases (LG WebOS TV compatible; excludes TrueHD 7.1-only remuxes)

Streams are **not** provided by this addon — every catalog item keeps `type: "movie"` and its real IMDb ID (`tt...`), so Stremio automatically opens full movie details from **Cinemeta** and fetches streams from your existing addons (**Comet**, **Torrentio**, **MediaFusion**, etc.).

## Install

- **Addon landing page:** https://diogormsf.github.io/stremio-live-concerts/
- **Manifest URL:** `https://diogormsf.github.io/stremio-live-concerts/manifest.json`
- **Direct install (Desktop / Mobile):** `stremio://diogormsf.github.io/stremio-live-concerts/manifest.json`

To install manually in Stremio:
1. Open Stremio → **Addons**.
2. Paste `https://diogormsf.github.io/stremio-live-concerts/manifest.json` into the search/addon URL bar.
3. Click **Install**.

> **Upgrading from v2.0.x or v1.x?** Remove the old **Live Concerts** addon and re-add the same manifest URL so Stremio picks up the new **Dolby Atmos 5.1** row and audio filter options.

## How Dolby Atmos 5.1 vs TrueHD 7.1 Detection Works

Many TV apps (including LG WebOS) play **DD+ / E-AC-3 Atmos 5.1** cleanly as Dolby Atmos, but ignore **TrueHD 7.1 Atmos** tracks found on Blu-ray remuxes.

During the build, [`src/sources/atmos.ts`](src/sources/atmos.ts) inspects public release filenames from Torrentio (no API key, no debrid, never stores or serves streams) and strictly separates the two formats per release:

- **`Atmos-5.1`** — non-TrueHD `DDP` / `DD+` / `E-AC-3` / `DDPA` Atmos (or explicit `5.1 Atmos` without `7.1`)
- **`Atmos-TrueHD`** — `TrueHD` Atmos releases

Results are persisted incrementally in `data/atmos-cache.json` (30-day TTL) with a circuit breaker so if a public endpoint ever rate-limits or blocks a CI IP, previously detected Atmos classifications are safely preserved. Each catalog item's description is prefixed with `[Atmos 5.1]`, `[TrueHD 7.1 Atmos]`, or `[Atmos 5.1 · TrueHD 7.1]` so you can tell before clicking.

*Tip for LG TV + soundbar users:* in your AIOStreams/Comet settings, prioritize `DD+` / `Atmos` and deprioritize/exclude `TrueHD` so concerts that have **both** formats put the LG-compatible 5.1 stream first.

## How the Rest of the Pipeline Works

The pipeline is written in **strict TypeScript** (Node.js 22+, zero runtime dependencies) and runs automatically every Sunday at `04:00 UTC` via GitHub Actions, publishing static JSON endpoints to GitHub Pages (HTTPS + `Access-Control-Allow-Origin: *` out of the box):

1. **Wikipedia MediaWiki API** (`src/sources/wikipedia.ts`) — collects pages from concert film, 3D concert film, music festival documentary, live video album (1970s–2020s), and MTV Unplugged categories (excluding stand-up comedy specials), resolves Wikidata QIDs, and extracts direct IMDb links for pages whose Wikidata item lacks `P345`.
2. **Wikidata SPARQL & API** (`src/sources/wikidata.ts`) — gathers concert films (`Q430525`), video albums (`Q10590726`), and films about concerts/music festivals (`Q182832` / `Q868557`), filters out stand-up comedy, pure biopics, and video compilations, and enriches genres via a two-tier performer/subject traversal (`P136`, `P175 -> P136`, `P921 -> P136`, with `P161 -> P136` fallback).
3. **IMDb Non-Commercial Datasets** (`src/sources/imdb.ts`) — streams `title.ratings.tsv.gz` and `title.basics.tsv.gz` using `zlib` + `readline` to validate all candidates **and** automatically discover additional high-confidence live concert films missing from Wikipedia/Wikidata.
4. **Cinemeta Verification** (`src/sources/cinemeta.ts`) — verifies every entry against `v3-cinemeta.strem.io` so every poster renders cleanly and works with Comet and other stream addons.
5. **Atmos Format Classification** (`src/sources/atmos.ts`) — tags `Atmos-5.1` vs `Atmos-TrueHD` using polite rate limiting, persistent caching, and a circuit breaker.

### Filters

Inside Stremio's **Discover → Concerts → Popular / Newest**, you can filter by audio format (`Atmos-5.1`, `Atmos-TrueHD`), genre (`Rock`, `Pop`, `Metal`, `Hip-Hop`, `Electronic`, `Jazz`, `Classical`, `Country`, `Festival`), or decade (`2020s`, `2010s`, `2000s`, `1990s`, `1980s`, `1970s`, `Classic`).

## Local Development

```bash
npm install
npm run typecheck
npm run compile

# Build the static addon into dist/ (caches IMDb datasets in .cache/ and Atmos results in data/atmos-cache.json)
node build/cli/build.js --cache-dir .cache --atmos-cache data/atmos-cache.json --base-url http://127.0.0.1:8080 --out-dir dist

# Force a full Atmos re-scan
node build/cli/build.js --cache-dir .cache --atmos-cache data/atmos-cache.json --refresh-atmos --out-dir dist

# Validate manifest.json, all catalog JSON pages, Atmos membership, uniqueness, and CORS serving
npm run validate
```

## License

MIT
