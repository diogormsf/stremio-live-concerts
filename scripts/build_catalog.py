#!/usr/bin/env python3
"""Build static Stremio catalog addon JSON files for live concert movies.

100% free, zero-API-key pipeline using only Python 3.12 stdlib:
  1. Wikipedia MediaWiki API (concert film & live video album categories)
  2. Wikidata SPARQL & wbgetentities API (IMDb IDs, genres, publication year)
  3. IMDb official free non-commercial datasets (title.basics & title.ratings)
  4. Stremio Cinemeta API (verify meta & poster availability)

Outputs a complete static Stremio v3 catalog-only addon into --out-dir (default: dist/).
"""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import datetime as dt
import gzip
import io
import json
import math
import re
import shutil
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

USER_AGENT = "StremioLiveConcerts/1.0 (https://github.com/diogormsf/stremio-live-concerts)"

WIKIPEDIA_CATEGORIES = [
    "Category:Concert_films",
    "Category:3D_concert_films",
    "Category:Documentary_films_about_music_festivals",
    "Category:Live_video_albums",
    "Category:1970s_live_video_albums",
    "Category:1980s_live_video_albums",
    "Category:1990s_live_video_albums",
    "Category:2000s_live_video_albums",
    "Category:2010s_live_video_albums",
    "Category:2020s_live_video_albums",
]
WIKIPEDIA_EXCLUDE_CATEGORIES = [
    "Category:Stand-up_comedy_specials_and_films",
]

CONCERT_FILM_QID = "Q430525"
STANDUP_QIDS = {"Q145806", "Q115555177", "Q19684520"}
BIOPIC_QID = "Q645928"

IMDB_BASICS_URL = "https://datasets.imdbws.com/title.basics.tsv.gz"
IMDB_RATINGS_URL = "https://datasets.imdbws.com/title.ratings.tsv.gz"
WIKIDATA_SPARQL_URL = "https://query.wikidata.org/sparql"
WIKIDATA_API_URL = "https://www.wikidata.org/w/api.php"
WIKIPEDIA_API_URL = "https://en.wikipedia.org/w/api.php"
CINEMETA_META_URL = "https://v3-cinemeta.strem.io/meta/movie/{imdb_id}.json"

ALLOWED_IMDB_TYPES = {"movie", "tvMovie", "tvSpecial", "video"}
MIN_RUNTIME_MINUTES = 25
PAGE_SIZE = 100

GENRE_ORDER = [
    "Rock",
    "Pop",
    "Metal",
    "Hip-Hop",
    "Electronic",
    "Jazz",
    "Classical",
    "Country",
    "Festival",
    "2020s",
    "2010s",
    "2000s",
    "1990s",
    "1980s",
    "1970s",
    "Classic",
]

# Carefully ordered regex rules for single-token URL-safe genre tags
GENRE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "Metal",
        re.compile(
            r"\b(heavy metal|thrash metal|death metal|black metal|doom metal|nu metal|"
            r"speed metal|power metal|progressive metal|metalcore|symphonic metal|metal)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Hip-Hop",
        re.compile(
            r"\b(hip[- ]?hop|rap|trap|gangsta rap|boom bap|grime|drill)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Electronic",
        re.compile(
            r"\b(electronic|edm|techno|house music|trance|dubstep|synth[- ]?pop|"
            r"electro|drum and bass|ambient|electronica|idm|rave)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Jazz",
        re.compile(
            r"\b(jazz|blues|bebop|swing|soul|funk|r&b|rhythm and blues|gospel|big band|bossa nova)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Classical",
        re.compile(
            r"\b(classical|opera|symphony|symphonic|orchestra|orchestral|chamber music|"
            r"choral|baroque|concerto|philharmonic|recital|ballet)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Country",
        re.compile(
            r"\b(country|bluegrass|folk|americana|alt-country|country rock|singer-songwriter)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Rock",
        re.compile(
            r"\b(rock|punk|grunge|alternative rock|indie rock|hard rock|classic rock|"
            r"progressive rock|psychedelic rock|post-punk|new wave|britpop|shoegaze|garage rock)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Pop",
        re.compile(
            r"\b(pop|k-pop|j-pop|dance-pop|teen pop|electropop|disco|europop|mandopop|cantopop)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Festival",
        re.compile(
            r"\b(music festival|festival|woodstock|coachella|glastonbury|lollapalooza|"
            r"monterey pop|live aid|wacken|download festival|reading festival|isle of wight)\b",
            re.IGNORECASE,
        ),
    ),
]


def http_get_bytes(
    url: str,
    headers: dict[str, str] | None = None,
    timeout: int = 30,
    retries: int = 3,
) -> bytes:
    req_headers = {"User-Agent": USER_AGENT, "Accept-Encoding": "identity"}
    if headers:
        req_headers.update(headers)

    last_err: Exception | None = None
    for attempt in range(retries):
        req = urllib.request.Request(url, headers=req_headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as err:
            last_err = err
            if err.code in (429, 500, 502, 503, 504) and attempt < retries - 1:
                retry_after = err.headers.get("Retry-After")
                wait = float(retry_after) if retry_after and retry_after.isdigit() else (2.0 ** (attempt + 1))
                time.sleep(min(wait, 20.0))
                continue
            raise
        except (urllib.error.URLError, TimeoutError, ConnectionError) as err:
            last_err = err
            if attempt < retries - 1:
                time.sleep(2.0 ** (attempt + 1))
                continue
            raise
    assert last_err is not None
    raise last_err


def http_get_json(url: str, headers: dict[str, str] | None = None, timeout: int = 30, retries: int = 3) -> Any:
    raw = http_get_bytes(url, headers=headers, timeout=timeout, retries=retries)
    return json.loads(raw.decode("utf-8"))


def chunked(items: list[str], size: int) -> list[list[str]]:
    return [items[i : i + size] for i in range(0, len(items), size)]


def wiki_api_get(params: dict[str, str]) -> dict[str, Any]:
    url = WIKIPEDIA_API_URL + "?" + urllib.parse.urlencode({**params, "format": "json"})
    return http_get_json(url, timeout=30)


def fetch_wikipedia_category_pages(category: str) -> list[str]:
    pages: list[str] = []
    cmcontinue: str | None = None
    while True:
        params = {
            "action": "query",
            "list": "categorymembers",
            "cmtitle": category,
            "cmtype": "page",
            "cmlimit": "500",
        }
        if cmcontinue:
            params["cmcontinue"] = cmcontinue
        data = wiki_api_get(params)
        for member in data.get("query", {}).get("categorymembers", []):
            title = member.get("title")
            if title:
                pages.append(title)
        cmcontinue = data.get("continue", {}).get("cmcontinue")
        if not cmcontinue:
            break
    return pages


def collect_wikipedia_qids() -> tuple[dict[str, set[str]], set[str]]:
    """Return (qid -> source_categories, excluded_qids)."""
    title_sources: dict[str, set[str]] = {}
    for cat in WIKIPEDIA_CATEGORIES:
        pages = fetch_wikipedia_category_pages(cat)
        print(f"  Wikipedia {cat}: {len(pages)} pages")
        for title in pages:
            title_sources.setdefault(title, set()).add(cat)

    excluded_titles: set[str] = set()
    for cat in WIKIPEDIA_EXCLUDE_CATEGORIES:
        try:
            pages = fetch_wikipedia_category_pages(cat)
            print(f"  Wikipedia EXCLUDE {cat}: {len(pages)} pages")
            excluded_titles.update(pages)
        except Exception as exc:
            print(f"  [warn] Could not fetch exclusion category {cat}: {exc}", file=sys.stderr)

    all_titles = sorted(set(title_sources.keys()) | excluded_titles)
    print(f"  Unique Wikipedia titles to resolve to QIDs: {len(all_titles)}")

    qid_sources: dict[str, set[str]] = {}
    excluded_qids: set[str] = set()

    for batch in chunked(all_titles, 50):
        data = wiki_api_get(
            {
                "action": "query",
                "prop": "pageprops",
                "ppprop": "wikibase_item",
                "titles": "|".join(batch),
            }
        )
        for page in data.get("query", {}).get("pages", {}).values():
            title = page.get("title", "")
            qid = page.get("pageprops", {}).get("wikibase_item")
            if not qid:
                continue
            if title in excluded_titles:
                excluded_qids.add(qid)
            if title in title_sources:
                qid_sources.setdefault(qid, set()).update(title_sources[title])
        time.sleep(0.05)

    for qid in excluded_qids:
        qid_sources.pop(qid, None)

    print(f"  Wikipedia resolved QIDs (after exclusions): {len(qid_sources)}")
    return qid_sources, excluded_qids


def collect_wikidata_sparql_qids() -> set[str]:
    sparql = """
SELECT DISTINCT ?item WHERE {
  { ?item wdt:P31/wdt:P279* wd:Q430525 . }
  UNION
  { ?item wdt:P136/wdt:P279* wd:Q430525 . }
  ?item wdt:P345 ?imdb .
  FILTER(STRSTARTS(?imdb, "tt"))
}
"""
    url = WIKIDATA_SPARQL_URL + "?" + urllib.parse.urlencode({"query": sparql})
    data = http_get_json(
        url,
        headers={"Accept": "application/sparql-results+json"},
        timeout=60,
    )
    qids: set[str] = set()
    for binding in data.get("results", {}).get("bindings", []):
        uri = binding.get("item", {}).get("value", "")
        if "/Q" in uri:
            qids.add(uri.rsplit("/", 1)[-1])
    print(f"  Wikidata SPARQL concert film QIDs: {len(qids)}")
    return qids


def get_claim_entity_ids(claims: dict[str, Any], prop: str) -> list[str]:
    out: list[str] = []
    for stmt in claims.get(prop, []):
        val = stmt.get("mainsnak", {}).get("datavalue", {}).get("value")
        if isinstance(val, dict) and isinstance(val.get("id"), str):
            out.append(val["id"])
    return out


def get_claim_strings(claims: dict[str, Any], prop: str) -> list[str]:
    out: list[str] = []
    for stmt in claims.get(prop, []):
        val = stmt.get("mainsnak", {}).get("datavalue", {}).get("value")
        if isinstance(val, str):
            out.append(val)
    return out


def get_earliest_year(claims: dict[str, Any], prop: str) -> int | None:
    years: list[int] = []
    for stmt in claims.get(prop, []):
        val = stmt.get("mainsnak", {}).get("datavalue", {}).get("value")
        if isinstance(val, dict):
            t = val.get("time", "")
            m = re.match(r"^\+(\d{4})-", t)
            if m:
                y = int(m.group(1))
                if 1900 <= y <= 2100:
                    years.append(y)
    return min(years) if years else None


def fetch_wikidata_entities(qids: list[str]) -> dict[str, dict[str, Any]]:
    entities: dict[str, dict[str, Any]] = {}
    batches = chunked(qids, 50)
    for idx, batch in enumerate(batches, 1):
        url = WIKIDATA_API_URL + "?" + urllib.parse.urlencode(
            {
                "action": "wbgetentities",
                "ids": "|".join(batch),
                "props": "claims|labels|descriptions",
                "languages": "en",
                "format": "json",
            }
        )
        data = http_get_json(url, timeout=40)
        for qid, ent in data.get("entities", {}).items():
            if "missing" not in ent:
                entities[qid] = ent
        if idx % 15 == 0 or idx == len(batches):
            print(f"    wbgetentities progress: {idx}/{len(batches)} batches ({len(entities)} entities)")
        time.sleep(0.05)
    return entities


def fetch_wikidata_labels(qids: list[str]) -> dict[str, str]:
    labels: dict[str, str] = {}
    for batch in chunked(qids, 50):
        url = WIKIDATA_API_URL + "?" + urllib.parse.urlencode(
            {
                "action": "wbgetentities",
                "ids": "|".join(batch),
                "props": "labels",
                "languages": "en",
                "format": "json",
            }
        )
        data = http_get_json(url, timeout=30)
        for qid, ent in data.get("entities", {}).items():
            lbl = ent.get("labels", {}).get("en", {}).get("value")
            if lbl:
                labels[qid] = lbl
        time.sleep(0.05)
    return labels


def open_imdb_dataset(url: str, filename: str, cache_dir: Path | None) -> Path | bytes:
    if cache_dir is not None:
        cache_dir.mkdir(parents=True, exist_ok=True)
        dest = cache_dir / filename
        if dest.exists() and dest.stat().st_size > 100_000:
            age_hours = (time.time() - dest.stat().st_mtime) / 3600.0
            if age_hours < 48:
                print(f"  Using cached {dest} ({dest.stat().st_size // 1024} KB)")
                return dest
        print(f"  Downloading {url} -> {dest} ...")
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=120) as resp, dest.open("wb") as fh:
            shutil.copyfileobj(resp, fh)
        print(f"  Downloaded {dest} ({dest.stat().st_size // 1024} KB)")
        return dest

    print(f"  Streaming {url} ...")
    return http_get_bytes(url, timeout=120)


def read_imdb_tsv_gz(source: Path | bytes, candidate_ids: set[str], id_col: int = 0) -> dict[str, list[str]]:
    rows: dict[str, list[str]] = {}
    stream: io.BufferedIOBase | Any
    if isinstance(source, Path):
        ctx = gzip.open(source, "rt", encoding="utf-8", errors="replace", newline="")
    else:
        ctx = gzip.open(io.BytesIO(source), "rt", encoding="utf-8", errors="replace", newline="")
    with ctx as fh:
        reader = csv.reader(fh, delimiter="\t", quoting=csv.QUOTE_NONE)
        next(reader, None)  # skip header
        for row in reader:
            if row and row[id_col] in candidate_ids:
                rows[row[id_col]] = row
    return rows


def extract_year(value: str | int | None) -> int | None:
    if value is None:
        return None
    if isinstance(value, int):
        return value if 1900 <= value <= 2100 else None
    m = re.search(r"\b(19\d{2}|20\d{2})\b", str(value))
    return int(m.group(1)) if m else None


def truncate_text(text: str, max_len: int = 260) -> str:
    clean = " ".join(text.split())
    if len(clean) <= max_len:
        return clean
    cut = clean.rfind(" ", 0, max_len - 1)
    if cut <= 40:
        cut = max_len - 1
    return clean[:cut].rstrip(" ,;:-") + "…"


def upgrade_poster_url(url: str) -> str:
    if url.startswith("http://"):
        url = "https://" + url[len("http://") :]
    if "images.metahub.space/poster/small/" in url:
        url = url.replace("images.metahub.space/poster/small/", "images.metahub.space/poster/medium/")
    return url


def fetch_cinemeta_meta(imdb_id: str) -> tuple[str, dict[str, Any] | None]:
    url = CINEMETA_META_URL.format(imdb_id=imdb_id)
    for attempt in range(2):
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                if resp.status != 200:
                    return imdb_id, None
                payload = json.loads(resp.read().decode("utf-8"))
                meta = payload.get("meta")
                if not isinstance(meta, dict):
                    return imdb_id, None
                return imdb_id, meta
        except urllib.error.HTTPError as err:
            if err.code == 404:
                return imdb_id, None
            if err.code in (429, 500, 502, 503, 504) and attempt == 0:
                time.sleep(0.8)
                continue
            return imdb_id, None
        except Exception:
            if attempt == 0:
                time.sleep(0.6)
                continue
            return imdb_id, None
    return imdb_id, None


def classify_concert_genres(
    title: str,
    description: str,
    wiki_cats: set[str],
    wd_genre_labels: list[str],
    year: int | None,
) -> list[str]:
    tags: set[str] = set()
    if "Category:Documentary_films_about_music_festivals" in wiki_cats:
        tags.add("Festival")

    # Primary signal: Wikidata genre labels
    genre_blob = " | ".join(wd_genre_labels)
    for tag, pattern in GENRE_PATTERNS:
        if pattern.search(genre_blob):
            tags.add(tag)

    # Secondary signal: title & description (helps categorize concerts missing Wikidata P136)
    text_blob = f"{title} {description}"
    for tag, pattern in GENRE_PATTERNS:
        if tag in ("Festival",) or tag not in tags:
            if tag == "Festival" and re.search(
                r"\b(festival|woodstock|coachella|glastonbury|lollapalooza|live aid|monterey pop|wacken|isle of wight)\b",
                text_blob,
                re.IGNORECASE,
            ):
                tags.add("Festival")
            elif tag != "Festival" and pattern.search(text_blob):
                tags.add(tag)

    # Decade tag
    if year is not None:
        if year >= 2020:
            tags.add("2020s")
        elif year >= 2010:
            tags.add("2010s")
        elif year >= 2000:
            tags.add("2000s")
        elif year >= 1990:
            tags.add("1990s")
        elif year >= 1980:
            tags.add("1980s")
        elif year >= 1970:
            tags.add("1970s")
        else:
            tags.add("Classic")

    return [g for g in GENRE_ORDER if g in tags]


def write_json_compact(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def emit_paginated_catalog(
    catalog_dir: Path,
    catalog_id: str,
    metas: list[dict[str, Any]],
    genre: str | None = None,
) -> int:
    """Write static Stremio catalog JSON files for an unfiltered feed or genre filter.

    Returns number of files written.
    """
    written = 0
    total = len(metas)
    sub_dir = catalog_dir / catalog_id

    if genre is None:
        # First page (no extra args)
        write_json_compact(catalog_dir / f"{catalog_id}.json", {"metas": metas[:PAGE_SIZE]})
        written += 1
        # Additional pages
        skip = PAGE_SIZE
        while skip < total:
            page = metas[skip : skip + PAGE_SIZE]
            write_json_compact(sub_dir / f"skip={skip}.json", {"metas": page})
            written += 1
            skip += PAGE_SIZE
        # Exact multiple of PAGE_SIZE needs empty terminator so Stremio stops paging cleanly
        if total > 0 and total % PAGE_SIZE == 0:
            write_json_compact(sub_dir / f"skip={total}.json", {"metas": []})
            written += 1
        return written

    # Genre-filtered catalog
    enc_genre = urllib.parse.quote(genre, safe="")
    write_json_compact(sub_dir / f"genre={enc_genre}.json", {"metas": metas[:PAGE_SIZE]})
    written += 1
    skip = PAGE_SIZE
    while skip < total:
        page = metas[skip : skip + PAGE_SIZE]
        write_json_compact(sub_dir / f"genre={enc_genre}&skip={skip}.json", {"metas": page})
        write_json_compact(sub_dir / f"skip={skip}&genre={enc_genre}.json", {"metas": page})
        written += 2
        skip += PAGE_SIZE
    if total > 0 and total % PAGE_SIZE == 0:
        write_json_compact(sub_dir / f"genre={enc_genre}&skip={total}.json", {"metas": []})
        write_json_compact(sub_dir / f"skip={total}&genre={enc_genre}.json", {"metas": []})
        written += 2
    return written


def build(base_url: str, out_dir: Path, cache_dir: Path | None) -> None:
    started = time.time()
    base_url = base_url.rstrip("/")
    repo_root = Path(__file__).resolve().parent.parent

    print("[1/6] Collecting concert film candidates from Wikipedia & Wikidata...")
    wiki_qid_sources, excluded_qids = collect_wikipedia_qids()
    sparql_qids = collect_wikidata_sparql_qids()
    sparql_qids -= excluded_qids

    all_qids = sorted(set(wiki_qid_sources.keys()) | sparql_qids)
    print(f"  Combined unique candidate QIDs: {len(all_qids)}")

    print("[2/6] Fetching Wikidata entities & IMDb IDs...")
    entities = fetch_wikidata_entities(all_qids)

    candidates: dict[str, dict[str, Any]] = {}
    all_genre_qids: set[str] = set()

    for qid, ent in entities.items():
        claims = ent.get("claims", {})
        imdb_ids = [i for i in get_claim_strings(claims, "P345") if re.match(r"^tt\d{5,9}$", i)]
        if not imdb_ids:
            continue

        p31_ids = set(get_claim_entity_ids(claims, "P31"))
        p136_ids = set(get_claim_entity_ids(claims, "P136"))
        all_genre_qids.update(p136_ids)

        is_explicit_concert = (
            CONCERT_FILM_QID in p31_ids
            or CONCERT_FILM_QID in p136_ids
            or qid in sparql_qids
        )
        is_standup = bool((p31_ids | p136_ids) & STANDUP_QIDS)
        is_biopic = (BIOPIC_QID in p31_ids or BIOPIC_QID in p136_ids) and not is_explicit_concert

        desc = ent.get("descriptions", {}).get("en", {}).get("value", "")
        label = ent.get("labels", {}).get("en", {}).get("value", "")
        if re.search(r"\bstand-?up\s+comedy\b", desc, re.IGNORECASE):
            is_standup = True

        if is_standup or is_biopic:
            continue

        wiki_cats = set(wiki_qid_sources.get(qid, set()))
        wd_year = get_earliest_year(claims, "P577")

        for imdb_id in imdb_ids:
            existing = candidates.get(imdb_id)
            if existing is None:
                candidates[imdb_id] = {
                    "imdb_id": imdb_id,
                    "qids": {qid},
                    "wiki_cats": wiki_cats,
                    "genre_qids": set(p136_ids),
                    "p31_ids": set(p31_ids),
                    "wd_label": label,
                    "wd_desc": desc,
                    "wd_year": wd_year,
                    "is_explicit_concert": is_explicit_concert,
                }
            else:
                existing["qids"].add(qid)
                existing["wiki_cats"].update(wiki_cats)
                existing["genre_qids"].update(p136_ids)
                existing["p31_ids"].update(p31_ids)
                existing["is_explicit_concert"] = existing["is_explicit_concert"] or is_explicit_concert
                if not existing["wd_label"] and label:
                    existing["wd_label"] = label
                if not existing["wd_desc"] and desc:
                    existing["wd_desc"] = desc
                if wd_year and (existing["wd_year"] is None or wd_year < existing["wd_year"]):
                    existing["wd_year"] = wd_year

    print(f"  Candidates with valid IMDb tt IDs (post-Wikidata filter): {len(candidates)}")
    print(f"  Fetching English labels for {len(all_genre_qids)} unique Wikidata genre QIDs...")
    genre_labels = fetch_wikidata_labels(sorted(all_genre_qids))

    print("[3/6] Filtering against official IMDb datasets (title.basics & title.ratings)...")
    candidate_ids = set(candidates.keys())
    basics_src = open_imdb_dataset(IMDB_BASICS_URL, "title.basics.tsv.gz", cache_dir)
    basics_rows = read_imdb_tsv_gz(basics_src, candidate_ids, id_col=0)
    print(f"  Matched in title.basics.tsv.gz: {len(basics_rows)}")

    filtered_ids: set[str] = set()
    imdb_info: dict[str, dict[str, Any]] = {}
    dropped_reasons: dict[str, int] = {}

    def drop(reason: str) -> None:
        dropped_reasons[reason] = dropped_reasons.get(reason, 0) + 1

    for imdb_id, cand in candidates.items():
        row = basics_rows.get(imdb_id)
        if not row or len(row) < 9:
            drop("missing_in_basics")
            continue
        # tconst, titleType, primaryTitle, originalTitle, isAdult, startYear, endYear, runtimeMinutes, genres
        title_type = row[1]
        primary_title = row[2]
        is_adult = row[4]
        start_year = int(row[5]) if row[5].isdigit() else None
        runtime_min = int(row[7]) if row[7].isdigit() else None
        imdb_genres = [] if row[8] == "\\N" else [g.strip() for g in row[8].split(",") if g.strip()]

        if is_adult != "0":
            drop("adult")
            continue
        if title_type not in ALLOWED_IMDB_TYPES:
            drop(f"type_{title_type}")
            continue
        if runtime_min is not None and runtime_min < MIN_RUNTIME_MINUTES:
            drop("too_short")
            continue

        wd_glabels = [genre_labels[g] for g in cand["genre_qids"] if g in genre_labels]
        wd_gblob = " | ".join(wd_glabels)
        if re.search(r"\bstand-?up\b", wd_gblob, re.IGNORECASE):
            drop("standup_genre")
            continue

        if "Comedy" in imdb_genres and "Music" not in imdb_genres and not cand["is_explicit_concert"]:
            drop("comedy_without_music")
            continue

        # Also drop titles with explicit stand-up comedy phrasing in IMDb title/description
        if re.search(r"\b(stand-?up|comedy special|live comedy)\b", f"{primary_title} {cand['wd_desc']}", re.IGNORECASE):
            if not cand["is_explicit_concert"]:
                drop("standup_text")
                continue

        filtered_ids.add(imdb_id)
        imdb_info[imdb_id] = {
            "title_type": title_type,
            "primary_title": primary_title,
            "start_year": start_year,
            "runtime_min": runtime_min,
            "imdb_genres": imdb_genres,
            "wd_genre_labels": wd_glabels,
        }

    print(f"  IMDb-filtered candidates: {len(filtered_ids)} (dropped: {dropped_reasons})")

    ratings_src = open_imdb_dataset(IMDB_RATINGS_URL, "title.ratings.tsv.gz", cache_dir)
    ratings_rows = read_imdb_tsv_gz(ratings_src, filtered_ids, id_col=0)
    print(f"  Matched in title.ratings.tsv.gz: {len(ratings_rows)}")

    for imdb_id, row in ratings_rows.items():
        if len(row) >= 3:
            try:
                imdb_info[imdb_id]["rating"] = float(row[1])
                imdb_info[imdb_id]["votes"] = int(row[2])
            except ValueError:
                pass

    print(f"[4/6] Verifying {len(filtered_ids)} candidates with Cinemeta (max_workers=12)...")
    verified_items: list[dict[str, Any]] = []
    cm_missing = 0
    cm_no_poster = 0
    cm_bad_type = 0
    cm_comedy_drop = 0

    sorted_ids = sorted(filtered_ids)
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        futures = {pool.submit(fetch_cinemeta_meta, imdb_id): imdb_id for imdb_id in sorted_ids}
        done_count = 0
        for fut in concurrent.futures.as_completed(futures):
            done_count += 1
            imdb_id, meta = fut.result()
            if done_count % 150 == 0 or done_count == len(sorted_ids):
                print(f"    Cinemeta progress: {done_count}/{len(sorted_ids)} (verified so far: {len(verified_items)})")
            if meta is None:
                cm_missing += 1
                continue

            if meta.get("type") and meta.get("type") != "movie":
                cm_bad_type += 1
                continue

            poster = meta.get("poster") or ""
            if not (poster.startswith("https://") or poster.startswith("http://")):
                cm_no_poster += 1
                continue
            poster = upgrade_poster_url(poster)

            cand = candidates[imdb_id]
            info = imdb_info[imdb_id]

            cm_genres = meta.get("genres") if isinstance(meta.get("genres"), list) else []
            if "Comedy" in cm_genres and "Music" not in cm_genres and not cand["is_explicit_concert"]:
                cm_comedy_drop += 1
                continue

            name = (meta.get("name") or info["primary_title"] or cand["wd_label"] or "").strip()
            if not name:
                cm_missing += 1
                continue

            year = (
                extract_year(meta.get("releaseInfo"))
                or extract_year(meta.get("year"))
                or info["start_year"]
                or cand["wd_year"]
            )

            votes = info.get("votes", 0)
            rating = info.get("rating")
            if rating is None:
                raw_cm_rating = meta.get("imdbRating")
                if raw_cm_rating:
                    try:
                        rating = float(raw_cm_rating)
                    except (ValueError, TypeError):
                        rating = None

            # Popularity-weighted Bayesian IMDb score
            r_val = rating if rating is not None else 6.5
            bayesian = (votes / (votes + 500.0)) * r_val + (500.0 / (votes + 500.0)) * 6.5
            score = bayesian + 0.35 * math.log10(votes + 1.0)

            description = (meta.get("description") or cand["wd_desc"] or "").strip()
            concert_genres = classify_concert_genres(
                title=name,
                description=description,
                wiki_cats=cand["wiki_cats"],
                wd_genre_labels=info["wd_genre_labels"],
                year=year,
            )

            item: dict[str, Any] = {
                "id": imdb_id,
                "type": "movie",
                "name": name,
                "poster": poster,
                "posterShape": "poster",
            }
            if year is not None:
                item["releaseInfo"] = str(year)
            if rating is not None:
                item["imdbRating"] = f"{rating:.1f}"
            if description:
                item["description"] = truncate_text(description, 260)
            if concert_genres:
                item["genres"] = concert_genres
            bg = meta.get("background")
            if isinstance(bg, str) and bg.startswith("https://"):
                item["background"] = bg

            verified_items.append(
                {
                    "meta": item,
                    "score": score,
                    "votes": votes,
                    "year": year or 0,
                    "name_sort": name.lower(),
                    "genres": concert_genres,
                    "is_explicit_concert": cand["is_explicit_concert"],
                }
            )

    print(
        f"  Cinemeta verified: {len(verified_items)} "
        f"(missing: {cm_missing}, no_poster: {cm_no_poster}, bad_type: {cm_bad_type}, comedy_drop: {cm_comedy_drop})"
    )

    if len(verified_items) < 50:
        raise RuntimeError(f"Too few verified concert films ({len(verified_items)}). Aborting build.")

    # Rank by popularity-weighted Bayesian IMDb score
    verified_items.sort(key=lambda x: (-x["score"], -x["votes"], -x["year"], x["name_sort"]))
    ordered_metas = [x["meta"] for x in verified_items]

    # Compute per-genre buckets (only emit genres with >= 1 item)
    genre_buckets: dict[str, list[dict[str, Any]]] = {}
    for g in GENRE_ORDER:
        items = [x["meta"] for x in verified_items if g in x["genres"]]
        if items:
            genre_buckets[g] = items

    genre_options = [g for g in GENRE_ORDER if g in genre_buckets]
    genre_counts = {g: len(genre_buckets[g]) for g in genre_options}

    print("[5/6] Generating static Stremio addon files...")
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    # .nojekyll so GitHub Pages serves files verbatim (including '=' and '&')
    (out_dir / ".nojekyll").write_text("", encoding="utf-8")

    catalog_id = "live-concerts"
    manifest = {
        "id": "io.github.diogormsf.liveconcerts",
        "version": "1.0.0",
        "name": "Live Concerts",
        "description": (
            "Metadata-only catalog of live concert films and music festival movies "
            "powered by Wikipedia, Wikidata, IMDb, and Cinemeta. Streams are handled "
            "automatically by your installed addons (e.g. Comet, Torrentio, MediaFusion)."
        ),
        "logo": f"{base_url}/logo.png",
        "resources": ["catalog"],
        "types": ["movie"],
        "idPrefixes": ["tt"],
        "catalogs": [
            {
                "type": "movie",
                "id": catalog_id,
                "name": "Live Concerts",
                "extra": [
                    {
                        "name": "genre",
                        "isRequired": False,
                        "options": genre_options,
                        "optionsLimit": 1,
                    },
                    {
                        "name": "skip",
                        "isRequired": False,
                    },
                ],
            }
        ],
        "behaviorHints": {
            "adult": False,
            "p2p": False,
        },
    }
    write_json_compact(out_dir / "manifest.json", manifest)

    catalog_movie_dir = out_dir / "catalog" / "movie"
    files_written = emit_paginated_catalog(catalog_movie_dir, catalog_id, ordered_metas, genre=None)
    for g in genre_options:
        files_written += emit_paginated_catalog(catalog_movie_dir, catalog_id, genre_buckets[g], genre=g)

    generated_at = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    stats = {
        "totalConcerts": len(ordered_metas),
        "generatedAt": generated_at,
        "baseUrl": base_url,
        "manifestUrl": f"{base_url}/manifest.json",
        "genreCounts": genre_counts,
        "sources": {
            "wikipediaQids": len(wiki_qid_sources),
            "wikidataSparqlQids": len(sparql_qids),
            "imdbCandidates": len(candidates),
            "imdbFiltered": len(filtered_ids),
            "cinemetaVerified": len(verified_items),
        },
        "topConcerts": [
            {
                "id": m["id"],
                "name": m["name"],
                "year": m.get("releaseInfo"),
                "rating": m.get("imdbRating"),
                "genres": m.get("genres", []),
            }
            for m in ordered_metas[:20]
        ],
    }
    write_json_compact(out_dir / "stats.json", stats)

    print("[6/6] Copying logo & web landing page assets...")
    logo_src = repo_root / "assets" / "logo.png"
    if logo_src.exists():
        shutil.copy2(logo_src, out_dir / "logo.png")
    else:
        print(f"  [warn] Missing logo at {logo_src}", file=sys.stderr)

    web_dir = repo_root / "web"
    if web_dir.exists():
        for src_path in web_dir.iterdir():
            if src_path.is_file():
                shutil.copy2(src_path, out_dir / src_path.name)

    elapsed = time.time() - started
    print(f"\nDone in {elapsed:.1f}s!")
    print(f"  Total live concerts: {len(ordered_metas)}")
    print(f"  Catalog JSON files written: {files_written}")
    print(f"  Genre counts: {genre_counts}")
    print("  Top 10 ranked concerts:")
    for i, m in enumerate(ordered_metas[:10], 1):
        print(f"    {i:2d}. {m['name']} ({m.get('releaseInfo', '?')}) — IMDb {m.get('imdbRating', 'N/A')} [{', '.join(m.get('genres', []))}]")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build static Stremio Live Concerts catalog addon.")
    parser.add_argument(
        "--base-url",
        default="https://diogormsf.github.io/stremio-live-concerts",
        help="Public base URL where the addon will be hosted (without trailing slash).",
    )
    parser.add_argument(
        "--out-dir",
        default="dist",
        help="Output directory for static addon files.",
    )
    parser.add_argument(
        "--cache-dir",
        default=None,
        help="Optional directory to cache downloaded IMDb TSV datasets locally.",
    )
    args = parser.parse_args()
    cache = Path(args.cache_dir) if args.cache_dir else None
    build(args.base_url, Path(args.out_dir), cache)


if __name__ == "__main__":
    main()
