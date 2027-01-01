import { CINEMETA_CONCURRENCY, CINEMETA_META_URL } from '../config.js';
import type {
  CandidateRecord,
  CinemetaMetaResponse,
  ImdbBasicRecord,
  ImdbRatingRecord,
  StremioMetaPreview,
  VerifiedConcert,
} from '../types.js';
import { classifyConcertGenres } from '../catalog/classify.js';
import { computePopularScore } from '../catalog/rank.js';
import { fetchWithRetry, mapWithConcurrency } from '../utils/http.js';
import { extractYear, truncateText, upgradePosterUrl } from '../utils/text.js';

async function fetchOneCinemeta(imdbId: string): Promise<CinemetaMetaResponse['meta']> {
  try {
    const resp = await fetchWithRetry(`${CINEMETA_META_URL}${imdbId}.json`, {
      timeoutMs: 10_000,
      retries: 2,
    });
    const payload = (await resp.json()) as CinemetaMetaResponse;
    if (payload.meta && typeof payload.meta === 'object') {
      return payload.meta;
    }
    return null;
  } catch {
    return null;
  }
}

export interface CinemetaVerificationResult {
  verified: VerifiedConcert[];
  missing: number;
  noPoster: number;
  badType: number;
  comedyDrop: number;
}

export async function verifyWithCinemeta(
  filteredIds: string[],
  candidates: Map<string, CandidateRecord>,
  imdbBasics: Map<string, ImdbBasicRecord>,
  imdbRatings: Map<string, ImdbRatingRecord>,
): Promise<CinemetaVerificationResult> {
  const sortedIds = [...filteredIds].sort();
  let done = 0;
  let missing = 0;
  let noPoster = 0;
  let badType = 0;
  let comedyDrop = 0;
  let verifiedCount = 0;

  const results = await mapWithConcurrency(sortedIds, CINEMETA_CONCURRENCY, async (imdbId) => {
    const meta = await fetchOneCinemeta(imdbId);
    done += 1;
    if (done % 250 === 0 || done === sortedIds.length) {
      console.log(`    Cinemeta progress: ${done}/${sortedIds.length} (verified so far: ${verifiedCount})`);
    }

    if (!meta) {
      missing += 1;
      return null;
    }

    if (meta.type && meta.type !== 'movie') {
      badType += 1;
      return null;
    }

    const rawPoster = typeof meta.poster === 'string' ? meta.poster : '';
    if (!(rawPoster.startsWith('https://') || rawPoster.startsWith('http://'))) {
      noPoster += 1;
      return null;
    }
    const poster = upgradePosterUrl(rawPoster);

    const cand = candidates.get(imdbId)!;
    const basic = imdbBasics.get(imdbId)!;
    const ratingRec = imdbRatings.get(imdbId);

    const cmGenres = Array.isArray(meta.genres) ? meta.genres : [];
    if (cmGenres.includes('Comedy') && !cmGenres.includes('Music') && !cand.isExplicitConcert) {
      comedyDrop += 1;
      return null;
    }

    const name = (meta.name ?? basic.primaryTitle ?? cand.wdLabel ?? '').trim();
    if (!name) {
      missing += 1;
      return null;
    }

    const year =
      basic.startYear ??
      extractYear(meta.releaseInfo) ??
      extractYear(meta.year) ??
      cand.wdYear;

    const votes = ratingRec?.numVotes ?? 0;
    let rating: number | null = ratingRec?.averageRating ?? null;
    if (rating === null && meta.imdbRating !== undefined && meta.imdbRating !== null) {
      const parsed = Number(meta.imdbRating);
      if (Number.isFinite(parsed) && parsed > 0) rating = parsed;
    }

    const description = (meta.description ?? cand.wdDesc ?? '').trim();
    const concertGenres = classifyConcertGenres({
      title: name,
      description,
      wikiCats: cand.wikiCats,
      primaryWdLabels: cand.wdGenreLabels,
      fallbackWdLabels: cand.wdFallbackGenreLabels,
      year,
    });

    const preview: StremioMetaPreview = {
      id: imdbId,
      type: 'movie',
      name,
      poster,
      posterShape: 'poster',
    };
    if (year !== null) preview.releaseInfo = String(year);
    if (rating !== null) preview.imdbRating = rating.toFixed(1);
    if (description) preview.description = truncateText(description, 260);
    if (concertGenres.length > 0) preview.genres = concertGenres;
    if (typeof meta.background === 'string' && meta.background.startsWith('https://')) {
      preview.background = meta.background;
    }

    verifiedCount += 1;
    const entry: VerifiedConcert = {
      meta: preview,
      score: computePopularScore(rating, votes),
      votes,
      rating,
      year,
      nameSort: name.toLowerCase(),
      genres: concertGenres,
      isExplicitConcert: cand.isExplicitConcert,
      atmos51: false,
      atmosTrueHd: false,
    };
    return entry;
  });

  const verified = results.filter((item): item is VerifiedConcert => item !== null);
  console.log(
    `  Cinemeta verified: ${verified.length} (missing: ${missing}, no_poster: ${noPoster}, bad_type: ${badType}, comedy_drop: ${comedyDrop})`,
  );

  return { verified, missing, noPoster, badType, comedyDrop };
}
