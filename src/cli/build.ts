#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { candidateHasMusicGenre } from '../catalog/classify.js';
import { emitStaticAddon } from '../catalog/emit.js';
import { rankNewest, rankPopular } from '../catalog/rank.js';
import { DEFAULT_BASE_URL, IMDB_ID_RE } from '../config.js';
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

interface CliArgs {
  baseUrl: string;
  outDir: string;
  cacheDir: string | null;
}

function parseArgs(argv: string[]): CliArgs {
  let baseUrl = DEFAULT_BASE_URL;
  let outDir = 'dist';
  let cacheDir: string | null = null;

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
    }
  }
  return { baseUrl, outDir, cacheDir };
}

async function main(): Promise<void> {
  const started = Date.now();
  const args = parseArgs(process.argv.slice(2));
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, '..', '..');

  console.log('[1/7] Collecting concert film candidates from Wikipedia & Wikidata...');
  const wiki = await collectWikipediaSources();
  const sparql = await collectWikidataSparqlQids();
  for (const excluded of wiki.excludedQids) {
    sparql.allQids.delete(excluded);
    sparql.explicitConcertQids.delete(excluded);
  }

  const allQids = Array.from(new Set([...wiki.qidSources.keys(), ...sparql.allQids])).sort();
  console.log(`  Combined unique candidate QIDs: ${allQids.length}`);

  console.log('[2/7] Fetching Wikidata entities & IMDb IDs...');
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

  console.log('[3/7] Validating & discovering concerts from official IMDb datasets...');
  const imdb = await filterAndDiscoverFromImdb(candidates, args.cacheDir);

  console.log('[4/7] Enriching music genres via Wikidata performer traversal (2-tier)...');
  const filteredIdList = Array.from(imdb.filteredIds).sort();
  const genreEnrichedItems = await enrichGenresFromWikidata(
    candidates,
    filteredIdList,
    candidateHasMusicGenre,
  );

  console.log(`[5/7] Verifying ${filteredIdList.length} candidates with Cinemeta...`);
  const cm = await verifyWithCinemeta(
    filteredIdList,
    candidates,
    imdb.imdbBasics,
    imdb.imdbRatings,
  );

  if (cm.verified.length < 100) {
    throw new Error(`Too few verified live concerts (${cm.verified.length}). Aborting build.`);
  }

  console.log('[6/7] Ranking Popular & Newest catalogs and generating static Stremio files...');
  const popular = rankPopular(cm.verified);
  const newest = rankNewest(cm.verified);

  const { filesWritten, genreCounts } = emitStaticAddon({
    baseUrl: args.baseUrl,
    outDir: args.outDir,
    repoRoot,
    popular,
    newest,
    sources: {
      wikipediaQids: wiki.qidSources.size,
      wikipediaDirectImdbIds: wikiDirectImdbIds,
      wikidataSparqlQids: sparql.allQids.size,
      wikidataCandidates: wd.candidates.size,
      imdbDiscovered: imdb.discoveredCount,
      imdbFilteredTotal: imdb.filteredIds.size,
      cinemetaVerified: cm.verified.length,
      genreEnrichedItems,
    },
  });

  const elapsedSec = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`[7/7] Done in ${elapsedSec}s!`);
  console.log(`  Total live concerts: ${popular.length}`);
  console.log(`  Catalog JSON files written: ${filesWritten}`);
  console.log(`  Genre counts: ${JSON.stringify(genreCounts)}`);
  console.log('  Top 15 Popular:');
  for (let i = 0; i < Math.min(15, popular.length); i += 1) {
    const item = popular[i]!;
    console.log(
      `    ${String(i + 1).padStart(2, ' ')}. ${item.meta.name} (${item.meta.releaseInfo ?? '?'}) — IMDb ${item.meta.imdbRating ?? 'N/A'} [${item.genres.join(', ')}]`,
    );
  }
  console.log('  Top 15 Newest:');
  for (let i = 0; i < Math.min(15, newest.length); i += 1) {
    const item = newest[i]!;
    console.log(
      `    ${String(i + 1).padStart(2, ' ')}. ${item.meta.name} (${item.meta.releaseInfo ?? '?'}) — IMDb ${item.meta.imdbRating ?? 'N/A'} [${item.genres.join(', ')}]`,
    );
  }
}

main().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
