import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  ATMOS_CACHE_MAX_AGE_DAYS,
  ATMOS_CIRCUIT_BREAKER_THRESHOLD,
  ATMOS_CONCURRENCY,
  ATMOS_REQUEST_DELAY_MS,
  TORRENTIO_STREAM_URL,
  USER_AGENT,
} from '../config.js';
import type { AtmosInfo } from '../types.js';
import { sleep } from '../utils/http.js';

interface TorrentioStreamItem {
  title?: string;
  name?: string;
  description?: string;
}

interface TorrentioResponse {
  streams?: TorrentioStreamItem[];
}

export interface AtmosDetectionResult {
  byImdbId: Map<string, AtmosInfo>;
  scanned: number;
  cacheHits: number;
  circuitBroken: boolean;
  atmos51Count: number;
  atmosTrueHdCount: number;
}

const HAS_ATMOS_RE = /\b(atmos|ddpa)\b/i;
const IS_TRUEHD_RE = /\btruehd\b/i;
const HAS_71_RE = /\b7[ .]1\b/i;
const HAS_51_RE = /\b5[ .]1\b/i;
const IS_DDPLUS_RE = /\b(ddp|dd\+|e-?ac-?3|ddpa)\b/i;

export function classifyStreamTitleAtmos(line: string): { atmos51: boolean; atmosTrueHd: boolean } {
  if (!line || !HAS_ATMOS_RE.test(line)) {
    return { atmos51: false, atmosTrueHd: false };
  }
  const isTrueHd = IS_TRUEHD_RE.test(line);
  if (isTrueHd) {
    return { atmos51: false, atmosTrueHd: true };
  }
  const has71 = HAS_71_RE.test(line);
  const has51 = HAS_51_RE.test(line);
  const isDdPlus = IS_DDPLUS_RE.test(line);

  const atmos51 = (isDdPlus && !has71) || (has51 && !has71);
  return { atmos51, atmosTrueHd: false };
}

function loadAtmosCache(cachePath: string): Record<string, AtmosInfo> {
  if (!existsSync(cachePath)) return {};
  try {
    const raw = JSON.parse(readFileSync(cachePath, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const clean: Record<string, AtmosInfo> = {};
    for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Partial<AtmosInfo>;
      if (
        typeof e.atmos51 === 'boolean' &&
        typeof e.atmosTrueHd === 'boolean' &&
        typeof e.checkedAt === 'string'
      ) {
        clean[id] = { atmos51: e.atmos51, atmosTrueHd: e.atmosTrueHd, checkedAt: e.checkedAt };
      }
    }
    return clean;
  } catch (err) {
    console.warn(`  [warn] Could not read Atmos cache ${cachePath}:`, err instanceof Error ? err.message : err);
    return {};
  }
}

function saveAtmosCache(cachePath: string, cache: Record<string, AtmosInfo>): void {
  const sorted: Record<string, AtmosInfo> = {};
  for (const key of Object.keys(cache).sort()) {
    sorted[key] = cache[key]!;
  }
  mkdirSync(path.dirname(cachePath), { recursive: true });
  writeFileSync(cachePath, JSON.stringify(sorted, null, 2) + '\n', 'utf8');
}

function isCacheFresh(entry: AtmosInfo | undefined, maxAgeDays: number): boolean {
  if (!entry) return false;
  const ts = Date.parse(entry.checkedAt);
  if (Number.isNaN(ts)) return false;
  const ageDays = (Date.now() - ts) / 86_400_000;
  return ageDays >= 0 && ageDays < maxAgeDays;
}

type ProbeOutcome =
  | { ok: true; atmos51: boolean; atmosTrueHd: boolean }
  | { ok: false; reason: string };

async function probeTorrentioAtmos(imdbId: string): Promise<ProbeOutcome> {
  const url = `${TORRENTIO_STREAM_URL}${imdbId}.json`;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const resp = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (resp.status === 404) {
        return { ok: true, atmos51: false, atmosTrueHd: false };
      }
      if (resp.status === 403) {
        return { ok: false, reason: 'HTTP 403' };
      }
      if (resp.status === 429) {
        if (attempt < 2) {
          const retryAfter = resp.headers.get('retry-after');
          const fallbackMs = attempt === 0 ? 15_000 : 35_000;
          const waitMs =
            retryAfter && /^\d+$/.test(retryAfter)
              ? Math.min(Number(retryAfter) * 1000, 60_000)
              : fallbackMs;
          console.warn(`    [warn] HTTP 429 on ${imdbId}; backing off ${Math.round(waitMs / 1000)}s (attempt ${attempt + 1}/2)...`);
          await sleep(waitMs);
          continue;
        }
        return { ok: false, reason: 'HTTP 429' };
      }
      if (resp.status >= 500 && resp.status <= 504) {
        if (attempt < 2) {
          await sleep(attempt === 0 ? 1000 : 2500);
          continue;
        }
        return { ok: false, reason: `HTTP ${resp.status}` };
      }
      if (!resp.ok) {
        return { ok: false, reason: `HTTP ${resp.status}` };
      }

      const payload = (await resp.json()) as TorrentioResponse;
      let atmos51 = false;
      let atmosTrueHd = false;
      for (const stream of payload.streams ?? []) {
        const rawTitle = stream.title ?? stream.description ?? '';
        const firstLine = rawTitle.split(/\r?\n/, 1)[0] ?? '';
        const classified = classifyStreamTitleAtmos(firstLine);
        if (classified.atmos51) atmos51 = true;
        if (classified.atmosTrueHd) atmosTrueHd = true;
        if (atmos51 && atmosTrueHd) break;
      }
      return { ok: true, atmos51, atmosTrueHd };
    } catch (err) {
      clearTimeout(timer);
      if (attempt < 2) {
        await sleep(attempt === 0 ? 800 : 2000);
        continue;
      }
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }
  return { ok: false, reason: 'exhausted retries' };
}

export async function detectAtmosFormats(
  orderedImdbIds: readonly string[],
  cachePath: string,
  refreshAll: boolean,
  maxProbes: number,
): Promise<AtmosDetectionResult> {
  const cache = loadAtmosCache(cachePath);
  const byImdbId = new Map<string, AtmosInfo>();
  const staleOrMissing: string[] = [];
  let cacheHits = 0;

  // Preserve caller's priority order (e.g. newest & most popular first)
  for (const id of orderedImdbIds) {
    const cached = cache[id];
    if (cached) {
      byImdbId.set(id, cached);
    }
    if (!refreshAll && isCacheFresh(cached, ATMOS_CACHE_MAX_AGE_DAYS)) {
      cacheHits += 1;
    } else {
      staleOrMissing.push(id);
    }
  }

  const toProbe = maxProbes > 0 ? staleOrMissing.slice(0, maxProbes) : staleOrMissing;
  const deferredCount = staleOrMissing.length - toProbe.length;
  console.log(
    `  Atmos cache: ${cacheHits} fresh hits, probing ${toProbe.length} of ${staleOrMissing.length} uncached/stale concerts ` +
      `(deferred=${deferredCount}, refresh=${refreshAll})`,
  );

  let scanned = 0;
  let consecutiveFailures = 0;
  let circuitBroken = false;
  let nextIdx = 0;
  let lastReason = '';

  async function worker(): Promise<void> {
    while (!circuitBroken && nextIdx < toProbe.length) {
      const idx = nextIdx;
      nextIdx += 1;
      const imdbId = toProbe[idx]!;
      const outcome = await probeTorrentioAtmos(imdbId);
      scanned += 1;

      if (outcome.ok) {
        consecutiveFailures = 0;
        const info: AtmosInfo = {
          atmos51: outcome.atmos51,
          atmosTrueHd: outcome.atmosTrueHd,
          checkedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        };
        cache[imdbId] = info;
        byImdbId.set(imdbId, info);
      } else {
        consecutiveFailures += 1;
        lastReason = outcome.reason;
        if (consecutiveFailures >= ATMOS_CIRCUIT_BREAKER_THRESHOLD) {
          circuitBroken = true;
          console.warn(
            `  [warn] Atmos circuit breaker tripped after ${consecutiveFailures} consecutive failures (${lastReason}); preserving cached results.`,
          );
          break;
        }
      }

      if (scanned % 40 === 0) {
        saveAtmosCache(cachePath, cache);
      }

      if (scanned % 25 === 0 || scanned === toProbe.length) {
        let c51 = 0;
        let cThd = 0;
        for (const id of orderedImdbIds) {
          const entry = byImdbId.get(id);
          if (entry?.atmos51) c51 += 1;
          if (entry?.atmosTrueHd) cThd += 1;
        }
        console.log(
          `    Atmos probe progress: ${scanned}/${toProbe.length} (Atmos 5.1: ${c51}, TrueHD 7.1: ${cThd})`,
        );
      }

      if (!circuitBroken && nextIdx < toProbe.length && ATMOS_REQUEST_DELAY_MS > 0) {
        await sleep(ATMOS_REQUEST_DELAY_MS);
      }
    }
  }

  if (toProbe.length > 0) {
    const workerCount = Math.min(ATMOS_CONCURRENCY, toProbe.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    saveAtmosCache(cachePath, cache);
  }

  let atmos51Count = 0;
  let atmosTrueHdCount = 0;
  for (const id of orderedImdbIds) {
    const entry = byImdbId.get(id);
    if (entry?.atmos51) atmos51Count += 1;
    if (entry?.atmosTrueHd) atmosTrueHdCount += 1;
  }

  console.log(
    `  Atmos detection complete: Atmos 5.1=${atmos51Count}, TrueHD 7.1=${atmosTrueHdCount} ` +
      `(scanned=${scanned}, cacheHits=${cacheHits}, circuitBroken=${circuitBroken})`,
  );

  return {
    byImdbId,
    scanned,
    cacheHits,
    circuitBroken,
    atmos51Count,
    atmosTrueHdCount,
  };
}
