#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import {
  ADDON_VERSION,
  CATALOG_DEFS,
  CATALOG_TYPE,
  IMDB_ID_RE,
  ITEM_TYPE,
  PAGE_SIZE,
  URL_SAFE_GENRE_RE,
} from '../config.js';
import type { StremioManifest, StremioMetaPreview } from '../types.js';

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(`Validation failed: ${message}`);
}

function listJsonFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listJsonFiles(full));
    } else if (entry.endsWith('.json')) {
      out.push(full);
    }
  }
  return out.sort();
}

function validateMeta(item: unknown, context: string): string {
  assert(item && typeof item === 'object', `${context}: item must be an object`);
  const m = item as Partial<StremioMetaPreview>;
  assert(typeof m.id === 'string' && IMDB_ID_RE.test(m.id), `${context}: invalid IMDb ID ${String(m.id)}`);
  assert(m.type === ITEM_TYPE, `${context} (${m.id}): item.type must be '${ITEM_TYPE}', got '${String(m.type)}'`);
  assert(typeof m.name === 'string' && m.name.trim().length > 0, `${context} (${m.id}): missing name`);
  assert(
    typeof m.poster === 'string' && m.poster.startsWith('https://'),
    `${context} (${m.id}): poster must be https:// URL, got ${String(m.poster)}`,
  );
  return m.id;
}

function mimeType(filePath: string): string {
  if (filePath.endsWith('.json')) return 'application/json; charset=utf-8';
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (filePath.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (filePath.endsWith('.png')) return 'image/png';
  return 'application/octet-stream';
}

async function runHttpChecks(
  distDir: string,
  catalogIds: string[],
  genreOptions: string[],
  totalCount: number,
): Promise<void> {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const target = path.resolve(distDir, rel);
    if (!target.startsWith(path.resolve(distDir)) || !existsSync(target) || statSync(target).isDirectory()) {
      res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
      res.end('Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': mimeType(target),
      'Access-Control-Allow-Origin': '*',
    });
    res.end(readFileSync(target));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object', 'Failed to bind local test server');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const checks: string[] = [
      `${base}/manifest.json`,
      `${base}/app.js`,
      `${base}/stats.json`,
      ...catalogIds.map((id) => `${base}/catalog/${CATALOG_TYPE}/${id}.json`),
    ];
    if (totalCount > PAGE_SIZE) {
      checks.push(`${base}/catalog/${CATALOG_TYPE}/${catalogIds[0]}/skip=100.json`);
    }
    for (const g of genreOptions.slice(0, 3)) {
      checks.push(`${base}/catalog/${CATALOG_TYPE}/${catalogIds[0]}/genre=${encodeURIComponent(g)}.json`);
    }
    if (genreOptions.includes('Atmos-5.1')) {
      checks.push(`${base}/catalog/${CATALOG_TYPE}/popular/genre=Atmos-5.1.json`);
    }
    if (genreOptions.includes('Atmos-TrueHD')) {
      checks.push(`${base}/catalog/${CATALOG_TYPE}/popular/genre=Atmos-TrueHD.json`);
    }

    for (const url of checks) {
      const resp = await fetch(url);
      assert(resp.status === 200, `${url}: expected HTTP 200, got ${resp.status}`);
      assert(
        resp.headers.get('access-control-allow-origin') === '*',
        `${url}: missing Access-Control-Allow-Origin: *`,
      );
      if (url.endsWith('.json')) {
        const parsed = await resp.json();
        assert(parsed && typeof parsed === 'object', `${url}: invalid JSON object`);
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let distDir = 'dist';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dist-dir' && argv[i + 1]) {
      distDir = argv[i + 1]!;
      i += 1;
    }
  }

  const absDist = path.resolve(distDir);
  assert(existsSync(absDist) && statSync(absDist).isDirectory(), `Missing dist directory: ${absDist}`);
  for (const required of ['.nojekyll', 'manifest.json', 'stats.json', 'logo.png', 'index.html', 'styles.css', 'app.js']) {
    assert(existsSync(path.join(absDist, required)), `Missing required output file: ${required}`);
  }

  const manifest = JSON.parse(readFileSync(path.join(absDist, 'manifest.json'), 'utf8')) as StremioManifest;
  assert(manifest.version === ADDON_VERSION, `Expected version ${ADDON_VERSION}, got ${manifest.version}`);
  assert(JSON.stringify(manifest.resources) === JSON.stringify(['catalog']), 'resources must be ["catalog"]');
  assert(JSON.stringify(manifest.types) === JSON.stringify([CATALOG_TYPE]), `types must be ["${CATALOG_TYPE}"]`);
  assert(JSON.stringify(manifest.idPrefixes) === JSON.stringify(['tt']), 'idPrefixes must be ["tt"]');
  assert(Array.isArray(manifest.catalogs) && manifest.catalogs.length === CATALOG_DEFS.length, 'Catalog count mismatch');

  const expectedIds = CATALOG_DEFS.map((d) => d.id);
  const actualIds = manifest.catalogs.map((c) => c.id);
  assert(JSON.stringify(actualIds) === JSON.stringify(expectedIds), `Catalog IDs mismatch: ${actualIds.join(', ')}`);

  let genreOptions: string[] = [];
  for (const cat of manifest.catalogs) {
    assert(cat.type === CATALOG_TYPE, `catalog '${cat.id}' type must be '${CATALOG_TYPE}'`);
    const genreExtra = cat.extra.find((e) => e.name === 'genre');
    assert(genreExtra && Array.isArray(genreExtra.options), `catalog '${cat.id}' missing genre options`);
    for (const g of genreExtra.options) {
      assert(URL_SAFE_GENRE_RE.test(g), `Genre '${g}' is not URL-safe single-token`);
    }
    if (cat.id === 'popular') {
      assert(genreExtra.options.length > 0, `catalog '${cat.id}' genre options must be non-empty`);
      genreOptions = genreExtra.options;
    }
    assert(cat.extra.some((e) => e.name === 'skip'), `catalog '${cat.id}' missing skip extra`);
  }

  const catalogRoot = path.join(absDist, 'catalog');
  const allJsonFiles = listJsonFiles(catalogRoot);
  assert(allJsonFiles.length >= 3, 'No catalog JSON files found');

  for (const file of allJsonFiles) {
    const payload = JSON.parse(readFileSync(file, 'utf8')) as { metas?: unknown };
    assert(Array.isArray(payload.metas), `${path.relative(absDist, file)}: missing metas array`);
    assert(payload.metas.length <= PAGE_SIZE, `${path.relative(absDist, file)}: exceeds page size ${PAGE_SIZE}`);
    for (const item of payload.metas) {
      validateMeta(item, path.relative(absDist, file));
    }
  }

  // Verify uniqueness and matching totals across unfiltered catalog feeds
  const counts = new Map<string, number>();
  for (const catId of actualIds) {
    const seen = new Set<string>();
    const items: StremioMetaPreview[] = [];
    const first = JSON.parse(
      readFileSync(path.join(catalogRoot, CATALOG_TYPE, `${catId}.json`), 'utf8'),
    ) as { metas: StremioMetaPreview[] };
    for (const m of first.metas) {
      items.push(m);
      seen.add(m.id);
    }

    let skip = PAGE_SIZE;
    while (true) {
      const pagePath = path.join(catalogRoot, CATALOG_TYPE, catId, `skip=${skip}.json`);
      if (!existsSync(pagePath)) break;
      const page = JSON.parse(readFileSync(pagePath, 'utf8')) as { metas: StremioMetaPreview[] };
      for (const m of page.metas) {
        items.push(m);
        seen.add(m.id);
      }
      if (page.metas.length < PAGE_SIZE) break;
      skip += PAGE_SIZE;
    }

    assert(items.length === seen.size, `Duplicate IMDb IDs found in catalog '${catId}'`);
    if (catId === 'atmos-51') {
      assert(items.length >= 1, `Expected >= 1 concert in 'atmos-51', got ${items.length}`);
      for (const m of items) {
        assert(
          Array.isArray(m.genres) && m.genres.includes('Atmos-5.1'),
          `atmos-51 item ${m.id} (${m.name}) is missing 'Atmos-5.1' genre tag`,
        );
      }
    } else {
      assert(items.length >= 100, `Expected >= 100 concerts in '${catId}', got ${items.length}`);
    }
    counts.set(catId, items.length);
  }

  const totalPopular = counts.get('popular')!;
  const totalNewest = counts.get('newest')!;
  const totalAtmos51 = counts.get('atmos-51')!;
  assert(totalPopular === totalNewest, `Catalog count mismatch: popular=${totalPopular}, newest=${totalNewest}`);

  await runHttpChecks(absDist, actualIds, genreOptions, totalPopular);

  console.log(
    `Validation PASSED: ${totalPopular} unique concerts (${totalAtmos51} Atmos 5.1) across ${actualIds.length} catalogs (${actualIds.join(', ')}), ` +
      `${genreOptions.length} genres (${genreOptions.join(', ')}), ${allJsonFiles.length} catalog JSON files, HTTP+CORS OK.`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
