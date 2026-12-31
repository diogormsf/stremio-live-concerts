#!/usr/bin/env python3
"""Validate generated static Stremio Live Concerts addon under dist/."""

from __future__ import annotations

import argparse
import functools
import http.server
import json
import re
import sys
import threading
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

URL_SAFE_GENRE_RE = re.compile(r"^[A-Za-z0-9-]+$")
IMDB_ID_RE = re.compile(r"^tt\d{5,9}$")


class CorsHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def log_message(self, format: str, *args: Any) -> None:
        # Quiet test server output
        pass


def assert_true(cond: bool, msg: str) -> None:
    if not cond:
        raise AssertionError(msg)


def validate_meta(item: Any, context: str) -> str:
    assert_true(isinstance(item, dict), f"{context}: item must be an object")
    imdb_id = item.get("id")
    assert_true(isinstance(imdb_id, str) and bool(IMDB_ID_RE.match(imdb_id)), f"{context}: invalid IMDb id {imdb_id!r}")
    assert_true(item.get("type") == "movie", f"{context} ({imdb_id}): type must be 'movie'")
    name = item.get("name")
    assert_true(isinstance(name, str) and len(name.strip()) > 0, f"{context} ({imdb_id}): missing name")
    poster = item.get("poster")
    assert_true(isinstance(poster, str) and poster.startswith("https://"), f"{context} ({imdb_id}): poster must be https:// URL, got {poster!r}")
    return imdb_id


def validate_dist(dist_dir: Path) -> None:
    assert_true(dist_dir.is_dir(), f"Missing dist directory: {dist_dir}")
    assert_true((dist_dir / ".nojekyll").exists(), "Missing dist/.nojekyll")
    assert_true((dist_dir / "logo.png").exists(), "Missing dist/logo.png")
    assert_true((dist_dir / "index.html").exists(), "Missing dist/index.html")
    assert_true((dist_dir / "stats.json").exists(), "Missing dist/stats.json")

    manifest_path = dist_dir / "manifest.json"
    assert_true(manifest_path.exists(), "Missing dist/manifest.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    # Manifest checks
    for field in ("id", "version", "name", "description", "resources", "types", "idPrefixes", "catalogs"):
        assert_true(field in manifest and manifest[field], f"manifest.json missing required field: {field}")

    assert_true(manifest["resources"] == ["catalog"], f"resources must be ['catalog'], got {manifest['resources']}")
    assert_true(manifest["types"] == ["movie"], f"types must be ['movie'], got {manifest['types']}")
    assert_true(manifest["idPrefixes"] == ["tt"], f"idPrefixes must be ['tt'], got {manifest['idPrefixes']}")
    assert_true(isinstance(manifest["catalogs"], list) and len(manifest["catalogs"]) == 1, "Expected exactly 1 catalog")

    cat = manifest["catalogs"][0]
    assert_true(cat.get("type") == "movie", "catalog[0].type must be 'movie'")
    cat_id = cat.get("id")
    assert_true(isinstance(cat_id, str) and len(cat_id) > 0, "catalog[0].id missing")
    assert_true(isinstance(cat.get("name"), str) and len(cat["name"]) > 0, "catalog[0].name missing")

    extra = cat.get("extra", [])
    genre_extra = next((e for e in extra if e.get("name") == "genre"), None)
    assert_true(genre_extra is not None, "catalog[0].extra missing 'genre'")
    genre_options: list[str] = genre_extra.get("options", [])
    assert_true(len(genre_options) >= 1, "catalog[0] genre options must be non-empty")
    for g in genre_options:
        assert_true(isinstance(g, str) and bool(URL_SAFE_GENRE_RE.match(g)), f"Genre option {g!r} is not URL-safe single-token")

    skip_extra = next((e for e in extra if e.get("name") == "skip"), None)
    assert_true(skip_extra is not None, "catalog[0].extra missing 'skip'")

    # Validate every JSON file under dist/catalog/
    catalog_root = dist_dir / "catalog"
    catalog_files = sorted(catalog_root.rglob("*.json"))
    assert_true(len(catalog_files) >= 1, "No catalog JSON files found under dist/catalog/")

    for path in catalog_files:
        payload = json.loads(path.read_text(encoding="utf-8"))
        assert_true(isinstance(payload, dict) and isinstance(payload.get("metas"), list), f"{path}: must contain 'metas' list")
        metas = payload["metas"]
        assert_true(len(metas) <= 100, f"{path}: page length {len(metas)} exceeds 100")
        for item in metas:
            validate_meta(item, str(path.relative_to(dist_dir)))

    # Validate uniqueness across unfiltered paginated feed
    unfiltered_ids: list[str] = []
    first_page = json.loads((catalog_root / "movie" / f"{cat_id}.json").read_text(encoding="utf-8"))["metas"]
    unfiltered_ids.extend(m["id"] for m in first_page)
    skip = 100
    while True:
        p = catalog_root / "movie" / cat_id / f"skip={skip}.json"
        if not p.exists():
            break
        page_metas = json.loads(p.read_text(encoding="utf-8"))["metas"]
        unfiltered_ids.extend(m["id"] for m in page_metas)
        if len(page_metas) < 100:
            break
        skip += 100

    assert_true(len(unfiltered_ids) == len(set(unfiltered_ids)), "Duplicate IMDb IDs found across unfiltered catalog pages")
    assert_true(len(unfiltered_ids) >= 50, f"Expected >= 50 total live concerts, got {len(unfiltered_ids)}")

    # Serve dist/ over local HTTP with CORS and test endpoints
    handler = functools.partial(CorsHandler, directory=str(dist_dir))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        base = f"http://127.0.0.1:{port}"
        urls_to_check = [
            f"{base}/manifest.json",
            f"{base}/catalog/movie/{cat_id}.json",
        ]
        if len(unfiltered_ids) > 100:
            urls_to_check.append(f"{base}/catalog/movie/{cat_id}/skip=100.json")
        for g in genre_options[:3]:
            urls_to_check.append(f"{base}/catalog/movie/{cat_id}/genre={urllib.parse.quote(g, safe='')}.json")

        for url in urls_to_check:
            with urllib.request.urlopen(url, timeout=10) as resp:
                assert_true(resp.status == 200, f"{url}: expected HTTP 200, got {resp.status}")
                assert_true(
                    resp.headers.get("Access-Control-Allow-Origin") == "*",
                    f"{url}: missing Access-Control-Allow-Origin: *",
                )
                data = json.loads(resp.read().decode("utf-8"))
                assert_true(isinstance(data, dict), f"{url}: response is not a JSON object")
    finally:
        server.shutdown()
        server.server_close()

    print(
        f"Validation PASSED: {len(unfiltered_ids)} unique concerts, "
        f"{len(genre_options)} genres ({', '.join(genre_options)}), "
        f"{len(catalog_files)} catalog JSON files, local HTTP+CORS checks OK."
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Validate generated Stremio addon dist directory.")
    parser.add_argument("--dist-dir", default="dist", help="Path to built dist directory.")
    args = parser.parse_args()
    validate_dist(Path(args.dist_dir))


if __name__ == "__main__":
    main()
