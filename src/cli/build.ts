#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { candidateHasMusicGenre } from '../catalog/classify.js';
import { emitStaticAddon } from '../catalog/emit.js';
import { rankNewest, rankPopular } from '../catalog/rank.js';
import {
  DEFAULT_ATMOS_CACHE_PATH,
  DEFAULT_BASE_URL,
  DEFAULT_MAX_ATMOS_PROBES,
  GENRE_ORDER,
  IMDB_ID_RE,
} from '../config.js';
import { detectAtmosFormats } from '../sources/atmos.js';
import { verifyWithCinemeta } from '../sources/cinemeta.js';
import { filterAndDiscoverFromImdb } from '../sources/imdb.js';
import {
  collectWikidataSparqlQids,
  enrichGenresFromWikidata,
  fetchWikidataCandidates,
} from '../sources/wikidata.js';
import {
  collectWikipediaSources,
  extractImdbIdsFromWikipediaExtlinks,
} from '../sources/wikipedia.js';
import type { CandidateRecord } from '../types.js';
import { truncateText } from '../utils/text.js';

interface CliArgs {
  baseUrl: string;
  outDir: string;
  cacheDir: string | null;
  atmosCachePath: string;
  maxAtmosProbes: number;
  refreshAtmos: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  let baseUrl = DEFAULT_BASE_URL;
  let outDir = 'dist';
  let cacheDir: string | null = null;
  let atmosCachePath = DEFAULT_ATMOS_CACHE_PATH;
  let maxAtmosProbes = DEFAULT_MAX_ATMOS_PROBES;
  let refreshAtmos = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base-url' && argv[i + 1]) {
      baseUrl = argv[i + 1]!;
      i += 1;
    } else if (arg === '--out-dir' && argv[i + 1]) {
      outDir = argv[i + 1]!;
      i += 1;
    } else if (arg === '--cache-dir' && argv[i + 1]) {
      cacheDir = argv[i + 1]!;
      i += 1;
    } else if (arg === '--atmos-cache' && argv[i + 1]) {
      atmosCachePath = argv[i + 1]!;
      i += 1;
    } else if (arg === '--max-atmos-probes' && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 0) maxAtmosProbes = Math.trunc(parsed);
      i += 1;
    } else if (arg === '--refresh-atmos') {
      refreshAtmos = true;
    }
  }
  return { baseUrl, outDir, cacheDir, atmosCachePath, maxAtmosProbes, refreshAtmos };
}

function formatAtmosBadge(atmos51: boolean, atmosTrueHd: boolean): string | null {
  if (atmos51 && atmosTrueHd) return '[Atmos 5.1 · TrueHD 7.1]';
  if (atmos51) return '[Atmos 5.1]';
  if (atmosTrueHd) return '[TrueHD 7.1 Atmos]';
  return null;
}

async function main(): Promise<void> {
  const started = Date.now();
  const args = parseArgs(process.argv.slice(2));
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, '..', '..');

  console.log('[1/8] Collecting concert film candidates from Wikipedia & Wikidata...');
  const wiki = await collectWikipediaSources();
  const sparql = await collectWikidataSparqlQids();
  for (const excluded of wiki.excludedQids) {
    sparql.allQids.delete(excluded);
    sparql.explicitConcertQids.delete(excluded);
  }

  const allQids = Array.from(new Set([...wiki.qidSources.keys(), ...sparql.allQids])).sort();
  console.log(`  Combined unique candidate QIDs: ${allQids.length}`);

  console.log('[2/8] Fetching Wikidata entities & IMDb IDs...');
  const wd = await fetchWikidataCandidates(allQids, wiki.qidSources, sparql.explicitConcertQids);
  const candidates = wd.candidates;

  // Fallback: extract IMDb IDs directly from Wikipedia external links for pages lacking P345
  const titleToWikiCats = new Map<string, Set<string>>();
  for (const qid of wd.qidsWithoutImdb) {
    const titles = wiki.qidToTitles.get(qid);
    const cats = wiki.qidSources.get(qid);
    if (!titles || !cats) continue;
    for (const t of titles) {
      titleToWikiCats.set(t, new Set(cats));
    }
  }
  for (const [title, cats] of wiki.titlesWithoutQid.entries()) {
    titleToWikiCats.set(title, new Set(cats));
  }

  const extlinkMap = await extractImdbIdsFromWikipediaExtlinks(Array.from(titleToWikiCats.keys()));
  let wikiDirectImdbIds = 0;
  for (const [title, imdbIds] of extlinkMap.entries()) {
    const cats = titleToWikiCats.get(title) ?? new Set<string>();
    for (const imdbId of imdbIds) {
      if (!IMDB_ID_RE.test(imdbId)) continue;
      if (!candidates.has(imdbId)) {
        wikiDirectImdbIds += 1;
        const cand: CandidateRecord = {
          imdbId,
          qids: new Set(),
          wikiCats: new Set(cats),
          genreQids: new Set(),
          p31Ids: new Set(),
          wdLabel: title,
          wdDesc: '',
          wdYear: null,
          wdGenreLabels: new Set(),
          wdFallbackGenreLabels: new Set(),
          isExplicitConcert:
            cats.has('Category:Concert_films') ||
            cats.has('Category:3D_concert_films') ||
            cats.has('Category:Documentary_films_about_music_festivals'),
          fromImdbDiscovery: false,
        };
        candidates.set(imdbId, cand);
      } else {
        const existing = candidates.get(imdbId)!;
        for (const c of cats) existing.wikiCats.add(c);
      }
    }
  }
  console.log(`  Total candidates after Wikipedia extlink fallback: ${candidates.size} (+${wikiDirectImdbIds} new)`);

  console.log('[3/8] Validating & discovering concerts from official IMDb datasets...');
  const imdb = await filterAndDiscoverFromImdb(candidates, args.cacheDir);

  console.log('[4/8] Enriching music genres via Wikidata performer traversal (2-tier)...');
  const filteredIdList = Array.from(imdb.filteredIds).sort();
  const genreEnrichedItems = await enrichGenresFromWikidata(
    candidates,
    filteredIdList,
    candidateHasMusicGenre,
  );

  console.log(`[5/8] Verifying ${filteredIdList.length} candidates with Cinemeta...`);
  const cm = await verifyWithCinemeta(
    filteredIdList,
    candidates,
    imdb.imdbBasics,
    imdb.imdbRatings,
  );

  if (cm.verified.length < 100) {
    throw new Error(`Too few verified live concerts (${cm.verified.length}). Aborting build.`);
  }

  console.log('[6/8] Detecting Dolby Atmos 5.1 vs TrueHD 7.1 Atmos releases...');
  // Prioritize modern & high-popularity concerts so Atmos 5.1 WEB-DLs and major remuxes are scanned first
  const prioritizedForAtmos = [...cm.verified].sort((a, b) => {
    const tier = (x: typeof a): number => {
      if ((x.year ?? 0) >= 2015) return 0;
      if (x.votes >= 200) return 1;
      return 2;
    };
    const ta = tier(a);
    const tb = tier(b);
    if (ta !== tb) return ta - tb;
    if (b.score !== a.score) return b.score - a.score;
    return b.votes - a.votes;
  });
  const atmosResult = await detectAtmosFormats(
    prioritizedForAtmos.map((v) => v.meta.id),
    args.atmosCachePath,
    args.refreshAtmos,
    args.maxAtmosProbes,
  );

  for (const item of cm.verified) {
    const info = atmosResult.byImdbId.get(item.meta.id);
    if (!info) continue;
    item.atmos51 = info.atmos51;
    item.atmosTrueHd = info.atmosTrueHd;

    const tagSet = new Set(item.genres);
    if (info.atmos51) tagSet.add('Atmos-5.1');
    if (info.atmosTrueHd) tagSet.add('Atmos-TrueHD');
    item.genres = GENRE_ORDER.filter((g) => tagSet.has(g));
    if (item.genres.length > 0) {
      item.meta.genres = item.genres;
    }

    const badge = formatAtmosBadge(info.atmos51, info.atmosTrueHd);
    if (badge) {
      const existingDesc = item.meta.description ?? '';
      item.meta.description = truncateText(existingDesc ? `${badge} ${existingDesc}` : badge, 260);
    }
  }

  console.log('[7/8] Ranking Popular, Newest & Dolby Atmos 5.1 catalogs and emitting static files...');
  const popular = rankPopular(cm.verified);
  const newest = rankNewest(cm.verified);
  const atmos51 = popular.filter((c) => c.atmos51);

  const { filesWritten, genreCounts } = emitStaticAddon({
    baseUrl: args.baseUrl,
    outDir: args.outDir,
    repoRoot,
    popular,
    newest,
    atmos51,
    atmosTrueHdCount: atmosResult.atmosTrueHdCount,
    sources: {
      wikipediaQids: wiki.qidSources.size,
      wikipediaDirectImdbIds: wikiDirectImdbIds,
      wikidataSparqlQids: sparql.allQids.size,
      wikidataCandidates: wd.candidates.size,
      imdbDiscovered: imdb.discoveredCount,
      imdbFilteredTotal: imdb.filteredIds.size,
      cinemetaVerified: cm.verified.length,
      genreEnrichedItems,
      atmosScanned: atmosResult.scanned,
      atmosCacheHits: atmosResult.cacheHits,
      atmosCircuitBroken: atmosResult.circuitBroken,
    },
  });

  const elapsedSec = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`[8/8] Done in ${elapsedSec}s!`);
  console.log(`  Total live concerts: ${popular.length}`);
  console.log(`  Atmos 5.1 (LG compatible): ${atmos51.length} | TrueHD 7.1 Atmos: ${atmosResult.atmosTrueHdCount}`);
  console.log(`  Catalog JSON files written: ${filesWritten}`);
  console.log(`  Genre counts: ${JSON.stringify(genreCounts)}`);
  console.log('  Top 15 Popular:');
  for (let i = 0; i < Math.min(15, popular.length); i += 1) {
    const item = popular[i]!;
    console.log(
      `    ${String(i + 1).padStart(2, ' ')}. ${item.meta.name} (${item.meta.releaseInfo ?? '?'}) — IMDb ${item.meta.imdbRating ?? 'N/A'} [${item.genres.join(', ')}]`,
    );
  }
  console.log('  Top 15 Dolby Atmos 5.1:');
  for (let i = 0; i < Math.min(15, atmos51.length); i += 1) {
    const item = atmos51[i]!;
    console.log(
      `    ${String(i + 1).padStart(2, ' ')}. ${item.meta.name} (${item.meta.releaseInfo ?? '?'}) — IMDb ${item.meta.imdbRating ?? 'N/A'} [${item.genres.join(', ')}]`,
    );
  }
}

main().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
