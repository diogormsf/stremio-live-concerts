import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

import {
  ALLOWED_IMDB_TYPES,
  CONCERT_TITLE_NEGATIVE_RE,
  CONCERT_TITLE_POSITIVE_RE,
  DISCOVERY_EXCLUDED_IMDB_GENRES,
  DISCOVERY_MIN_RUNTIME_MINUTES,
  DISCOVERY_MIN_VOTES,
  DISCOVERY_UNKNOWN_RUNTIME_MOVIE_MIN_VOTES,
  IMDB_BASICS_URL,
  IMDB_CACHE_MAX_AGE_HOURS,
  IMDB_RATINGS_URL,
  MIN_RUNTIME_MINUTES,
  STANDUP_TEXT_RE,
  USER_AGENT,
} from '../config.js';
import type { CandidateRecord, ImdbBasicRecord, ImdbRatingRecord } from '../types.js';

async function getDatasetStream(
  url: string,
  filename: string,
  cacheDir: string | null,
): Promise<NodeJS.ReadableStream> {
  if (cacheDir) {
    mkdirSync(cacheDir, { recursive: true });
    const dest = path.join(cacheDir, filename);
    if (existsSync(dest)) {
      const stats = statSync(dest);
      const ageHours = (Date.now() - stats.mtimeMs) / 3_600_000;
      if (stats.size > 100_000 && ageHours < IMDB_CACHE_MAX_AGE_HOURS) {
        console.log(`  Using cached ${dest} (${Math.round(stats.size / 1024)} KB)`);
        return createReadStream(dest);
      }
    }

    console.log(`  Downloading ${url} -> ${dest} ...`);
    const resp = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
    if (!resp.ok || !resp.body) {
      throw new Error(`Failed to download ${url}: HTTP ${resp.status}`);
    }
    await pipeline(Readable.fromWeb(resp.body as never), createWriteStream(dest));
    const sizeKb = Math.round(statSync(dest).size / 1024);
    console.log(`  Downloaded ${dest} (${sizeKb} KB)`);
    return createReadStream(dest);
  }

  console.log(`  Streaming ${url} ...`);
  const resp = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!resp.ok || !resp.body) {
    throw new Error(`Failed to stream ${url}: HTTP ${resp.status}`);
  }
  return Readable.fromWeb(resp.body as never);
}

async function readLineByLineGzip(
  rawStream: NodeJS.ReadableStream,
  onRow: (cols: string[]) => void,
): Promise<void> {
  const gunzip = createGunzip();
  rawStream.pipe(gunzip);

  const rl = readline.createInterface({
    input: gunzip,
    crlfDelay: Infinity,
  });

  let isHeader = true;
  for await (const line of rl) {
    if (isHeader) {
      isHeader = false;
      continue;
    }
    if (!line) continue;
    onRow(line.split('\t'));
  }
}

export interface ImdbFilterResult {
  imdbBasics: Map<string, ImdbBasicRecord>;
  imdbRatings: Map<string, ImdbRatingRecord>;
  discoveredCount: number;
  filteredIds: Set<string>;
  droppedReasons: Record<string, number>;
}

export async function filterAndDiscoverFromImdb(
  candidates: Map<string, CandidateRecord>,
  cacheDir: string | null,
): Promise<ImdbFilterResult> {
  // 1. Load all ratings first so discovery can check numVotes in a single basics pass
  const ratingsStream = await getDatasetStream(IMDB_RATINGS_URL, 'title.ratings.tsv.gz', cacheDir);
  const allRatings = new Map<string, ImdbRatingRecord>();
  await readLineByLineGzip(ratingsStream, (cols) => {
    if (cols.length < 3) return;
    const tconst = cols[0]!;
    const avg = Number(cols[1]);
    const votes = Number(cols[2]);
    if (Number.isFinite(avg) && Number.isFinite(votes)) {
      allRatings.set(tconst, { averageRating: avg, numVotes: Math.trunc(votes) });
    }
  });
  console.log(`  Loaded ${allRatings.size} ratings from title.ratings.tsv.gz`);

  // 2. Single streaming pass over title.basics.tsv.gz
  const basicsStream = await getDatasetStream(IMDB_BASICS_URL, 'title.basics.tsv.gz', cacheDir);
  const matchedBasics = new Map<string, ImdbBasicRecord>();
  const discoveredIds: string[] = [];

  await readLineByLineGzip(basicsStream, (cols) => {
    if (cols.length < 9) return;
    const tconst = cols[0]!;
    const titleType = cols[1]!;
    const primaryTitle = cols[2]!;
    const isAdult = cols[4]!;
    const startYearRaw = cols[5]!;
    const runtimeRaw = cols[7]!;
    const genresRaw = cols[8]!;

    const isKnownCandidate = candidates.has(tconst);

    if (!isKnownCandidate) {
      // High-precision automated live concert discovery
      if (isAdult !== '0') return;
      if (!ALLOWED_IMDB_TYPES.has(titleType)) return;
      if (genresRaw === '\\N') return;

      const genres = genresRaw.split(',').map((g) => g.trim()).filter(Boolean);
      if (!genres.includes('Music')) return;
      if (genres.some((g) => DISCOVERY_EXCLUDED_IMDB_GENRES.has(g))) return;

      const rating = allRatings.get(tconst);
      const votes = rating?.numVotes ?? 0;
      if (votes < DISCOVERY_MIN_VOTES) return;

      const runtimeMinutes = /^\d+$/.test(runtimeRaw) ? Number(runtimeRaw) : null;
      if (runtimeMinutes !== null) {
        if (runtimeMinutes < DISCOVERY_MIN_RUNTIME_MINUTES) return;
      } else if (!(titleType === 'movie' && votes >= DISCOVERY_UNKNOWN_RUNTIME_MOVIE_MIN_VOTES)) {
        return;
      }

      if (!CONCERT_TITLE_POSITIVE_RE.test(primaryTitle)) return;
      if (CONCERT_TITLE_NEGATIVE_RE.test(primaryTitle)) return;
      if (STANDUP_TEXT_RE.test(primaryTitle)) return;

      discoveredIds.push(tconst);
      matchedBasics.set(tconst, {
        tconst,
        titleType,
        primaryTitle,
        isAdult,
        startYear: /^\d+$/.test(startYearRaw) ? Number(startYearRaw) : null,
        runtimeMinutes,
        genres,
      });
      return;
    }

    matchedBasics.set(tconst, {
      tconst,
      titleType,
      primaryTitle,
      isAdult,
      startYear: /^\d+$/.test(startYearRaw) ? Number(startYearRaw) : null,
      runtimeMinutes: /^\d+$/.test(runtimeRaw) ? Number(runtimeRaw) : null,
      genres: genresRaw === '\\N' ? [] : genresRaw.split(',').map((g) => g.trim()).filter(Boolean),
    });
  });

  console.log(
    `  Matched ${matchedBasics.size} titles in title.basics.tsv.gz (newly discovered via IMDb: ${discoveredIds.length})`,
  );

  // Add discovered titles into the candidate map
  for (const imdbId of discoveredIds) {
    if (!candidates.has(imdbId)) {
      const basic = matchedBasics.get(imdbId)!;
      candidates.set(imdbId, {
        imdbId,
        qids: new Set(),
        wikiCats: new Set(),
        genreQids: new Set(),
        p31Ids: new Set(),
        wdLabel: basic.primaryTitle,
        wdDesc: '',
        wdYear: basic.startYear,
        wdGenreLabels: new Set(),
        wdFallbackGenreLabels: new Set(),
        isExplicitConcert: true,
        fromImdbDiscovery: true,
      });
    }
  }

  // Filter all candidates consistently
  const filteredIds = new Set<string>();
  const droppedReasons: Record<string, number> = {};
  const drop = (reason: string): void => {
    droppedReasons[reason] = (droppedReasons[reason] ?? 0) + 1;
  };

  const finalRatings = new Map<string, ImdbRatingRecord>();
  for (const [imdbId, cand] of candidates.entries()) {
    const basic = matchedBasics.get(imdbId);
    if (!basic) {
      drop('missing_in_basics');
      continue;
    }
    if (basic.isAdult !== '0') {
      drop('adult');
      continue;
    }
    if (!ALLOWED_IMDB_TYPES.has(basic.titleType)) {
      drop(`type_${basic.titleType}`);
      continue;
    }
    if (basic.runtimeMinutes !== null && basic.runtimeMinutes < MIN_RUNTIME_MINUTES) {
      drop('too_short');
      continue;
    }

    const wdGenreBlob = Array.from(cand.wdGenreLabels).join(' | ');
    if (/\bstand-?up\b/i.test(wdGenreBlob)) {
      drop('standup_genre');
      continue;
    }

    if (
      basic.genres.includes('Comedy') &&
      !basic.genres.includes('Music') &&
      !cand.isExplicitConcert
    ) {
      drop('comedy_without_music');
      continue;
    }

    if (
      !cand.isExplicitConcert &&
      basic.genres.some((g) => DISCOVERY_EXCLUDED_IMDB_GENRES.has(g))
    ) {
      drop('fiction_genre');
      continue;
    }

    if (STANDUP_TEXT_RE.test(`${basic.primaryTitle} ${cand.wdDesc}`) && !cand.isExplicitConcert) {
      drop('standup_text');
      continue;
    }

    filteredIds.add(imdbId);
    const r = allRatings.get(imdbId);
    if (r) finalRatings.set(imdbId, r);
  }

  console.log(
    `  IMDb filtered candidates: ${filteredIds.size} (newly discovered: ${discoveredIds.length}, dropped: ${JSON.stringify(droppedReasons)})`,
  );

  return {
    imdbBasics: matchedBasics,
    imdbRatings: finalRatings,
    discoveredCount: discoveredIds.length,
    filteredIds,
    droppedReasons,
  };
}
