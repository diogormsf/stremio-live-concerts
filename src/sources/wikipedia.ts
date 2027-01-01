import {
  WIKIPEDIA_API_URL,
  WIKIPEDIA_CATEGORIES,
  WIKIPEDIA_EXCLUDE_CATEGORIES,
  WIKIPEDIA_EXTLINK_BATCH_SIZE,
  WIKIPEDIA_TITLE_BATCH_SIZE,
} from '../config.js';
import { chunk, fetchJson, sleep } from '../utils/http.js';

interface WikiCategoryResponse {
  query?: {
    categorymembers?: Array<{ title?: string }>;
  };
  continue?: {
    cmcontinue?: string;
  };
}

interface WikiPagePropsResponse {
  query?: {
    pages?: Record<
      string,
      {
        title?: string;
        pageprops?: { wikibase_item?: string };
      }
    >;
  };
}

interface WikiExtLinksResponse {
  query?: {
    pages?: Record<
      string,
      {
        title?: string;
        extlinks?: Array<{ '*'?: string; url?: string }>;
      }
    >;
  };
  continue?: {
    elcontinue?: string;
  };
}

export interface WikipediaCollection {
  qidSources: Map<string, Set<string>>;
  qidToTitles: Map<string, Set<string>>;
  excludedQids: Set<string>;
  titlesWithoutQid: Map<string, Set<string>>;
}

async function wikiApiGet<T>(params: Record<string, string>): Promise<T> {
  const qs = new URLSearchParams({ ...params, format: 'json' });
  return fetchJson<T>(`${WIKIPEDIA_API_URL}?${qs.toString()}`, { timeoutMs: 30_000 });
}

async function fetchCategoryPages(category: string): Promise<string[]> {
  const pages: string[] = [];
  let cmcontinue: string | undefined;

  while (true) {
    const params: Record<string, string> = {
      action: 'query',
      list: 'categorymembers',
      cmtitle: category,
      cmtype: 'page',
      cmlimit: '500',
    };
    if (cmcontinue) params.cmcontinue = cmcontinue;

    const data = await wikiApiGet<WikiCategoryResponse>(params);
    for (const member of data.query?.categorymembers ?? []) {
      if (member.title) pages.push(member.title);
    }

    cmcontinue = data.continue?.cmcontinue;
    if (!cmcontinue) break;
  }

  return pages;
}

export async function collectWikipediaSources(): Promise<WikipediaCollection> {
  const titleSources = new Map<string, Set<string>>();

  for (const cat of WIKIPEDIA_CATEGORIES) {
    const pages = await fetchCategoryPages(cat);
    console.log(`  Wikipedia ${cat}: ${pages.length} pages`);
    for (const title of pages) {
      let set = titleSources.get(title);
      if (!set) {
        set = new Set<string>();
        titleSources.set(title, set);
      }
      set.add(cat);
    }
  }

  const excludedTitles = new Set<string>();
  for (const cat of WIKIPEDIA_EXCLUDE_CATEGORIES) {
    try {
      const pages = await fetchCategoryPages(cat);
      console.log(`  Wikipedia EXCLUDE ${cat}: ${pages.length} pages`);
      for (const title of pages) excludedTitles.add(title);
    } catch (err) {
      console.warn(`  [warn] Could not fetch exclusion category ${cat}:`, err);
    }
  }

  const allTitles = Array.from(new Set([...titleSources.keys(), ...excludedTitles])).sort();
  console.log(`  Unique Wikipedia titles to resolve to QIDs: ${allTitles.length}`);

  const qidSources = new Map<string, Set<string>>();
  const qidToTitles = new Map<string, Set<string>>();
  const excludedQids = new Set<string>();
  const titlesWithoutQid = new Map<string, Set<string>>();

  for (const batch of chunk(allTitles, WIKIPEDIA_TITLE_BATCH_SIZE)) {
    const data = await wikiApiGet<WikiPagePropsResponse>({
      action: 'query',
      prop: 'pageprops',
      ppprop: 'wikibase_item',
      titles: batch.join('|'),
    });

    for (const page of Object.values(data.query?.pages ?? {})) {
      const title = page.title ?? '';
      if (!title) continue;
      const qid = page.pageprops?.wikibase_item;
      const isExcluded = excludedTitles.has(title);
      const cats = titleSources.get(title);

      if (!qid) {
        if (!isExcluded && cats) {
          titlesWithoutQid.set(title, new Set(cats));
        }
        continue;
      }

      if (isExcluded) {
        excludedQids.add(qid);
        continue;
      }

      if (cats) {
        let srcSet = qidSources.get(qid);
        if (!srcSet) {
          srcSet = new Set<string>();
          qidSources.set(qid, srcSet);
        }
        for (const c of cats) srcSet.add(c);

        let tSet = qidToTitles.get(qid);
        if (!tSet) {
          tSet = new Set<string>();
          qidToTitles.set(qid, tSet);
        }
        tSet.add(title);
      }
    }

    await sleep(40);
  }

  for (const qid of excludedQids) {
    qidSources.delete(qid);
    qidToTitles.delete(qid);
  }

  console.log(
    `  Wikipedia resolved QIDs: ${qidSources.size} (without QID: ${titlesWithoutQid.size}, excluded QIDs: ${excludedQids.size})`,
  );

  return { qidSources, qidToTitles, excludedQids, titlesWithoutQid };
}

const IMDB_EXTLINK_RE = /imdb\.com\/title\/(tt\d{5,9})(?:[/?#]|$)/i;

export async function extractImdbIdsFromWikipediaExtlinks(
  titles: string[],
): Promise<Map<string, Set<string>>> {
  const result = new Map<string, Set<string>>();
  if (titles.length === 0) return result;

  const uniqueTitles = Array.from(new Set(titles)).sort();
  console.log(`  Checking Wikipedia external links for IMDb IDs on ${uniqueTitles.length} titles...`);

  const batches = chunk(uniqueTitles, WIKIPEDIA_EXTLINK_BATCH_SIZE);
  for (let i = 0; i < batches.length; i += 1) {
    const batch = batches[i]!;
    let elcontinue: string | undefined;
    let safety = 0;

    while (safety < 8) {
      safety += 1;
      const params: Record<string, string> = {
        action: 'query',
        prop: 'extlinks',
        ellimit: '500',
        elquery: 'imdb.com',
        titles: batch.join('|'),
      };
      if (elcontinue) params.elcontinue = elcontinue;

      let data: WikiExtLinksResponse;
      try {
        data = await wikiApiGet<WikiExtLinksResponse>(params);
      } catch {
        break;
      }

      for (const page of Object.values(data.query?.pages ?? {})) {
        const title = page.title ?? '';
        if (!title) continue;
        for (const link of page.extlinks ?? []) {
          const url = link.url ?? link['*'] ?? '';
          const match = IMDB_EXTLINK_RE.exec(url);
          if (match?.[1]) {
            let set = result.get(title);
            if (!set) {
              set = new Set<string>();
              result.set(title, set);
            }
            set.add(match[1].toLowerCase());
          }
        }
      }

      elcontinue = data.continue?.elcontinue;
      if (!elcontinue) break;
    }

    if ((i + 1) % 10 === 0 || i + 1 === batches.length) {
      console.log(`    extlinks progress: ${i + 1}/${batches.length} batches (${result.size} pages with IMDb links)`);
    }
    await sleep(40);
  }

  let totalIds = 0;
  for (const set of result.values()) totalIds += set.size;
  console.log(`  Wikipedia extlinks extracted ${totalIds} IMDb links across ${result.size} pages`);
  return result;
}
