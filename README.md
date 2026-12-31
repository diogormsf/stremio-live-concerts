# Live Concerts — Stremio Catalog Addon

A **100% free, metadata-only Stremio catalog addon** that adds a dedicated **Live Concerts** category under **Movies**, populated exclusively with live concert films and music festival movies.

Streams are **not** provided by this addon — every entry uses its real IMDb ID (`tt...`) so Stremio automatically loads full movie details from **Cinemeta** and fetches streams from your existing addons (**Comet**, **Torrentio**, **MediaFusion**, etc.).

## Install

- **Addon landing page:** https://diogormsf.github.io/stremio-live-concerts/
- **Manifest URL:** `https://diogormsf.github.io/stremio-live-concerts/manifest.json`
- **Direct install (Desktop / Mobile):** `stremio://diogormsf.github.io/stremio-live-concerts/manifest.json`

To install manually in Stremio:
1. Open Stremio → **Addons**.
2. Paste `https://diogormsf.github.io/stremio-live-concerts/manifest.json` into the search/addon URL bar.
3. Click **Install**.

## How It Works (Zero Cost, Zero API Keys)

A pure Python 3.12 standard-library pipeline (`scripts/build_catalog.py`) runs automatically every Sunday via GitHub Actions and publishes static JSON endpoints to GitHub Pages (which includes HTTPS and `Access-Control-Allow-Origin: *` out of the box):

1. **Wikipedia MediaWiki API** — gathers titles from concert film, 3D concert film, music festival documentary, and live video album categories (excluding stand-up comedy specials).
2. **Wikidata SPARQL & API** — merges all items classified as concert film (`Q430525`) and resolves IMDb IDs (`P345`), genres (`P136`), and release years (`P577`).
3. **IMDb Non-Commercial Datasets** — cross-checks `title.basics.tsv.gz` and `title.ratings.tsv.gz` to filter adult/short/non-concert entries and rank titles by a popularity-weighted Bayesian IMDb score.
4. **Cinemeta Verification** — verifies every title against `v3-cinemeta.strem.io` so every item renders a valid poster and opens cleanly with Comet and other stream addons.

### Genre & Decade Filters

Inside Stremio's **Discover → Movies → Live Concerts** tab, you can filter by genre (`Rock`, `Pop`, `Metal`, `Hip-Hop`, `Electronic`, `Jazz`, `Classical`, `Country`, `Festival`) or decade (`2020s`, `2010s`, `2000s`, `1990s`, `1980s`, `1970s`, `Classic`). Only filters with matching titles are exposed in `manifest.json`.

## Local Development

No third-party Python packages are required.

```bash
# Regenerate the 256x256 addon logo (already committed at assets/logo.png)
python3 scripts/generate_logo.py

# Build the static addon into dist/ (caches IMDb datasets in .cache/)
python3 scripts/build_catalog.py --cache-dir .cache --base-url http://127.0.0.1:8080

# Validate manifest.json, all catalog JSON pages, uniqueness, and CORS serving
python3 scripts/validate_addon.py --dist-dir dist

# Preview locally
python3 -m http.server 8080 --directory dist
```

## License

MIT
