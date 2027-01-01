import {
  BIOPIC_QID,
  CONCERT_FILM_QID,
  IMDB_ID_RE,
  STANDUP_QIDS,
  STANDUP_TEXT_RE,
  VIDEO_COMPILATION_RE,
  WIKIDATA_API_URL,
  WIKIDATA_ENTITY_BATCH_SIZE,
  WIKIDATA_SPARQL_BATCH_SIZE,
  WIKIDATA_SPARQL_URL,
} from '../config.js';
import type { CandidateRecord } from '../types.js';
import { chunk, fetchJson, sleep } from '../utils/http.js';

interface SparqlResponse {
  results?: {
    bindings?: Array<Record<string, { value?: string }>>;
  };
}

interface WikidataClaim {
  mainsnak?: {
    datavalue?: {
      value?: string | { id?: string; time?: string };
    };
  };
}

interface WikidataEntity {
  missing?: string;
  labels?: { en?: { value?: string } };
  descriptions?: { en?: { value?: string } };
  claims?: Record<string, WikidataClaim[]>;
}

interface WbGetEntitiesResponse {
  entities?: Record<string, WikidataEntity>;
}

async function sparqlQuery(query: string, timeoutMs = 60_000, retries = 3): Promise<SparqlResponse> {
  return fetchJson<SparqlResponse>(WIKIDATA_SPARQL_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/sparql-results+json',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    },
    body: new URLSearchParams({ query }).toString(),
    timeoutMs,
    retries,
  });
}

function getClaimEntityIds(claims: Record<string, WikidataClaim[]> | undefined, prop: string): string[] {
  const out: string[] = [];
  for (const stmt of claims?.[prop] ?? []) {
    const val = stmt.mainsnak?.datavalue?.value;
    if (val && typeof val === 'object' && typeof val.id === 'string') {
      out.push(val.id);
    }
  }
  return out;
}

function getClaimStrings(claims: Record<string, WikidataClaim[]> | undefined, prop: string): string[] {
  const out: string[] = [];
  for (const stmt of claims?.[prop] ?? []) {
    const val = stmt.mainsnak?.datavalue?.value;
    if (typeof val === 'string') out.push(val);
  }
  return out;
}

function getEarliestYear(claims: Record<string, WikidataClaim[]> | undefined, prop: string): number | null {
  const years: number[] = [];
  for (const stmt of claims?.[prop] ?? []) {
    const val = stmt.mainsnak?.datavalue?.value;
    if (val && typeof val === 'object' && typeof val.time === 'string') {
      const m = /^\+(\d{4})-/.exec(val.time);
      if (m) {
        const y = Number(m[1]);
        if (y >= 1900 && y <= 2100) years.push(y);
      }
    }
  }
  return years.length ? Math.min(...years) : null;
}

export async function collectWikidataSparqlQids(): Promise<{
  allQids: Set<string>;
  explicitConcertQids: Set<string>;
}> {
  const subQueries: ReadonlyArray<{ name: string; isConcert: boolean; query: string }> = [
    {
      name: 'concert_film',
      isConcert: true,
      query: `SELECT DISTINCT ?item WHERE { { ?item wdt:P31 wd:Q430525 . } UNION { ?item wdt:P136 wd:Q430525 . } ?item wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
    },
    {
      name: 'video_album',
      isConcert: false,
      query: `SELECT DISTINCT ?item WHERE { ?item wdt:P31 wd:Q10590726 . ?item wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
    },
    {
      name: 'concert_subject',
      isConcert: true,
      query: `SELECT DISTINCT ?item WHERE { VALUES ?subj { wd:Q182832 wd:Q868557 } ?item wdt:P921 ?subj ; wdt:P31 wd:Q11424 ; wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt")) }`,
    },
  ];

  const allQids = new Set<string>();
  const explicitConcertQids = new Set<string>();

  for (let i = 0; i < subQueries.length; i += 1) {
    const sub = subQueries[i]!;
    try {
      const data = await sparqlQuery(sub.query, 30_000, 2);
      let count = 0;
      for (const row of data.results?.bindings ?? []) {
        const uri = row.item?.value ?? '';
        const idx = uri.lastIndexOf('/Q');
        if (idx === -1) continue;
        const qid = uri.slice(idx + 1);
        allQids.add(qid);
        if (sub.isConcert) explicitConcertQids.add(qid);
        count += 1;
      }
      console.log(`  Wikidata SPARQL [${sub.name}]: ${count} QIDs`);
    } catch (err) {
      console.warn(
        `  [warn] Wikidata SPARQL [${sub.name}] failed (continuing):`,
        err instanceof Error ? err.message : err,
      );
    }
    if (i < subQueries.length - 1) {
      await sleep(300);
    }
  }

  console.log(
    `  Wikidata SPARQL total: ${allQids.size} QIDs (explicit concert films: ${explicitConcertQids.size})`,
  );
  return { allQids, explicitConcertQids };
}

export interface WikidataCandidateResult {
  candidates: Map<string, CandidateRecord>;
  qidsWithoutImdb: Set<string>;
}

export async function fetchWikidataCandidates(
  allQids: string[],
  wikiQidSources: Map<string, Set<string>>,
  explicitSparqlQids: Set<string>,
): Promise<WikidataCandidateResult> {
  const entities = new Map<string, WikidataEntity>();
  const batches = chunk(allQids, WIKIDATA_ENTITY_BATCH_SIZE);

  for (let i = 0; i < batches.length; i += 1) {
    const batch = batches[i]!;
    const qs = new URLSearchParams({
      action: 'wbgetentities',
      ids: batch.join('|'),
      props: 'claims|labels|descriptions',
      languages: 'en',
      format: 'json',
    });
    const data = await fetchJson<WbGetEntitiesResponse>(`${WIKIDATA_API_URL}?${qs.toString()}`, {
      timeoutMs: 40_000,
    });
    for (const [qid, ent] of Object.entries(data.entities ?? {})) {
      if (!('missing' in ent)) {
        entities.set(qid, ent);
      }
    }
    if ((i + 1) % 15 === 0 || i + 1 === batches.length) {
      console.log(`    wbgetentities progress: ${i + 1}/${batches.length} batches (${entities.size} entities)`);
    }
    await sleep(40);
  }

  const candidates = new Map<string, CandidateRecord>();
  const qidsWithoutImdb = new Set<string>();
  const allGenreQids = new Set<string>();

  for (const [qid, ent] of entities.entries()) {
    const claims = ent.claims;
    const imdbIds = getClaimStrings(claims, 'P345').filter((id) => IMDB_ID_RE.test(id));

    const p31Ids = new Set(getClaimEntityIds(claims, 'P31'));
    const p136Ids = new Set(getClaimEntityIds(claims, 'P136'));
    const desc = ent.descriptions?.en?.value ?? '';
    const label = ent.labels?.en?.value ?? '';

    const isExplicitConcert =
      p31Ids.has(CONCERT_FILM_QID) ||
      p136Ids.has(CONCERT_FILM_QID) ||
      explicitSparqlQids.has(qid);

    const isStandup =
      [...p31Ids, ...p136Ids].some((id) => STANDUP_QIDS.has(id)) || STANDUP_TEXT_RE.test(desc);
    const isBiopic = (p31Ids.has(BIOPIC_QID) || p136Ids.has(BIOPIC_QID)) && !isExplicitConcert;

    const looksLikeCompilation =
      VIDEO_COMPILATION_RE.test(`${label} ${desc}`) &&
      !isExplicitConcert &&
      !/\b(concert|live)\b/i.test(`${label} ${desc}`);

    if (isStandup || isBiopic || looksLikeCompilation) {
      continue;
    }

    if (imdbIds.length === 0) {
      if (wikiQidSources.has(qid)) {
        qidsWithoutImdb.add(qid);
      }
      continue;
    }

    for (const g of p136Ids) allGenreQids.add(g);

    const wikiCats = wikiQidSources.get(qid) ?? new Set<string>();
    const wdYear = getEarliestYear(claims, 'P577');

    for (const imdbId of imdbIds) {
      const existing = candidates.get(imdbId);
      if (!existing) {
        candidates.set(imdbId, {
          imdbId,
          qids: new Set([qid]),
          wikiCats: new Set(wikiCats),
          genreQids: new Set(p136Ids),
          p31Ids: new Set(p31Ids),
          wdLabel: label,
          wdDesc: desc,
          wdYear,
          wdGenreLabels: new Set(),
          wdFallbackGenreLabels: new Set(),
          isExplicitConcert,
          fromImdbDiscovery: false,
        });
      } else {
        existing.qids.add(qid);
        for (const c of wikiCats) existing.wikiCats.add(c);
        for (const g of p136Ids) existing.genreQids.add(g);
        for (const p of p31Ids) existing.p31Ids.add(p);
        existing.isExplicitConcert = existing.isExplicitConcert || isExplicitConcert;
        if (!existing.wdLabel && label) existing.wdLabel = label;
        if (!existing.wdDesc && desc) existing.wdDesc = desc;
        if (wdYear !== null && (existing.wdYear === null || wdYear < existing.wdYear)) {
          existing.wdYear = wdYear;
        }
      }
    }
  }

  // Resolve English labels for direct P136 genre QIDs
  const genreLabels = new Map<string, string>();
  const genreBatches = chunk(Array.from(allGenreQids).sort(), WIKIDATA_ENTITY_BATCH_SIZE);
  for (const batch of genreBatches) {
    const qs = new URLSearchParams({
      action: 'wbgetentities',
      ids: batch.join('|'),
      props: 'labels',
      languages: 'en',
      format: 'json',
    });
    const data = await fetchJson<WbGetEntitiesResponse>(`${WIKIDATA_API_URL}?${qs.toString()}`, {
      timeoutMs: 30_000,
    });
    for (const [qid, ent] of Object.entries(data.entities ?? {})) {
      const lbl = ent.labels?.en?.value;
      if (lbl) genreLabels.set(qid, lbl);
    }
    await sleep(30);
  }

  for (const cand of candidates.values()) {
    for (const gqid of cand.genreQids) {
      const lbl = genreLabels.get(gqid);
      if (lbl) cand.wdGenreLabels.add(lbl);
    }
  }

  console.log(
    `  Wikidata candidates with IMDb IDs: ${candidates.size} (Wikipedia QIDs missing P345: ${qidsWithoutImdb.size})`,
  );

  return { candidates, qidsWithoutImdb };
}

export async function enrichGenresFromWikidata(
  candidates: Map<string, CandidateRecord>,
  imdbIds: string[],
  hasMusicGenreFn: (cand: CandidateRecord) => boolean,
): Promise<number> {
  if (imdbIds.length === 0) return 0;

  let enriched = 0;

  // Tier 1: film P136, performer P175->P136, main-subject P921->P136
  const tier1Batches = chunk(imdbIds, WIKIDATA_SPARQL_BATCH_SIZE);
  console.log(`  Tier 1 Wikidata performer-genre enrichment: ${tier1Batches.length} batches...`);

  for (let i = 0; i < tier1Batches.length; i += 1) {
    const batch = tier1Batches[i]!;
    const values = batch.map((id) => `"${id}"`).join(' ');
    const query = `
SELECT ?imdb (GROUP_CONCAT(DISTINCT ?genreLabel; SEPARATOR="|") AS ?genres) WHERE {
  VALUES ?imdb { ${values} }
  ?item wdt:P345 ?imdb .
  {
    ?item wdt:P136 ?g .
  } UNION {
    ?item wdt:P175 ?perf .
    ?perf wdt:P136 ?g .
  } UNION {
    ?item wdt:P921 ?subj .
    ?subj wdt:P136 ?g .
  }
  ?g rdfs:label ?genreLabel .
  FILTER(LANG(?genreLabel) = "en")
}
GROUP BY ?imdb
`;
    try {
      const data = await sparqlQuery(query, 45_000);
      for (const row of data.results?.bindings ?? []) {
        const imdbId = row.imdb?.value;
        const genresStr = row.genres?.value;
        if (!imdbId || !genresStr) continue;
        const cand = candidates.get(imdbId);
        if (!cand) continue;
        const before = cand.wdGenreLabels.size;
        for (const g of genresStr.split('|')) {
          const clean = g.trim();
          if (clean) cand.wdGenreLabels.add(clean);
        }
        if (cand.wdGenreLabels.size > before) enriched += 1;
      }
    } catch (err) {
      console.warn(`    [warn] Tier 1 SPARQL batch ${i + 1} failed:`, err instanceof Error ? err.message : err);
    }
    if ((i + 1) % 5 === 0 || i + 1 === tier1Batches.length) {
      console.log(`    Tier 1 progress: ${i + 1}/${tier1Batches.length} batches`);
    }
    await sleep(120);
  }

  // Tier 2 fallback: cast member P161->P136 only for items still missing a music genre
  const stillMissing = imdbIds.filter((id) => {
    const cand = candidates.get(id);
    return cand ? !hasMusicGenreFn(cand) : false;
  });

  if (stillMissing.length > 0) {
    const tier2Batches = chunk(stillMissing, WIKIDATA_SPARQL_BATCH_SIZE);
    console.log(
      `  Tier 2 fallback (cast P161->P136) for ${stillMissing.length} untagged concerts (${tier2Batches.length} batches)...`,
    );

    for (let i = 0; i < tier2Batches.length; i += 1) {
      const batch = tier2Batches[i]!;
      const values = batch.map((id) => `"${id}"`).join(' ');
      const query = `
SELECT ?imdb (GROUP_CONCAT(DISTINCT ?genreLabel; SEPARATOR="|") AS ?genres) WHERE {
  VALUES ?imdb { ${values} }
  ?item wdt:P345 ?imdb .
  ?item wdt:P161 ?cast .
  ?cast wdt:P136 ?g .
  ?g rdfs:label ?genreLabel .
  FILTER(LANG(?genreLabel) = "en")
}
GROUP BY ?imdb
`;
      try {
        const data = await sparqlQuery(query, 45_000);
        for (const row of data.results?.bindings ?? []) {
          const imdbId = row.imdb?.value;
          const genresStr = row.genres?.value;
          if (!imdbId || !genresStr) continue;
          const cand = candidates.get(imdbId);
          if (!cand) continue;
          const before = cand.wdFallbackGenreLabels.size;
          for (const g of genresStr.split('|')) {
            const clean = g.trim();
            if (clean) cand.wdFallbackGenreLabels.add(clean);
          }
          if (cand.wdFallbackGenreLabels.size > before) enriched += 1;
        }
      } catch (err) {
        console.warn(`    [warn] Tier 2 SPARQL batch ${i + 1} failed:`, err instanceof Error ? err.message : err);
      }
      await sleep(120);
    }
  }

  console.log(`  Wikidata genre enrichment updated ${enriched} records`);
  return enriched;
}
