import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  ADDON_DESCRIPTION,
  ADDON_ID,
  ADDON_NAME,
  ADDON_VERSION,
  ATMOS_GENRE_ORDER,
  CATALOG_DEFS,
  CATALOG_TYPE,
  GENRE_ORDER,
  PAGE_SIZE,
} from '../config.js';
import type { CatalogStats, StremioManifest, StremioMetaPreview, VerifiedConcert } from '../types.js';
import { normalizeUrlParam } from '../utils/text.js';

function writeJsonCompact(filePath: string, data: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(data), 'utf8');
}

function emitPaginatedCatalog(
  catalogTypeDir: string,
  catalogId: string,
  metas: readonly StremioMetaPreview[],
  genre: string | null,
): number {
  let written = 0;
  const total = metas.length;
  const subDir = path.join(catalogTypeDir, catalogId);

  if (genre === null) {
    writeJsonCompact(path.join(catalogTypeDir, `${catalogId}.json`), {
      metas: metas.slice(0, PAGE_SIZE),
    });
    written += 1;

    for (let skip = PAGE_SIZE; skip < total; skip += PAGE_SIZE) {
      writeJsonCompact(path.join(subDir, `skip=${skip}.json`), {
        metas: metas.slice(skip, skip + PAGE_SIZE),
      });
      written += 1;
    }

    if (total > 0 && total % PAGE_SIZE === 0) {
      writeJsonCompact(path.join(subDir, `skip=${total}.json`), { metas: [] });
      written += 1;
    }
    return written;
  }

  const encGenre = normalizeUrlParam(genre);
  writeJsonCompact(path.join(subDir, `genre=${encGenre}.json`), {
    metas: metas.slice(0, PAGE_SIZE),
  });
  written += 1;

  for (let skip = PAGE_SIZE; skip < total; skip += PAGE_SIZE) {
    const page = { metas: metas.slice(skip, skip + PAGE_SIZE) };
    writeJsonCompact(path.join(subDir, `genre=${encGenre}&skip=${skip}.json`), page);
    writeJsonCompact(path.join(subDir, `skip=${skip}&genre=${encGenre}.json`), page);
    written += 2;
  }

  if (total > 0 && total % PAGE_SIZE === 0) {
    const empty = { metas: [] };
    writeJsonCompact(path.join(subDir, `genre=${encGenre}&skip=${total}.json`), empty);
    writeJsonCompact(path.join(subDir, `skip=${total}&genre=${encGenre}.json`), empty);
    written += 2;
  }

  return written;
}

export interface EmitOptions {
  baseUrl: string;
  outDir: string;
  repoRoot: string;
  popular: readonly VerifiedConcert[];
  newest: readonly VerifiedConcert[];
  atmos51: readonly VerifiedConcert[];
  atmosTrueHdCount: number;
  sources: CatalogStats['sources'];
}

export function emitStaticAddon(options: EmitOptions): { filesWritten: number; genreCounts: Record<string, number> } {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const { outDir, repoRoot, popular, newest, atmos51, atmosTrueHdCount, sources } = options;
  const atmosSet = new Set<string>(ATMOS_GENRE_ORDER);

  const genreCounts: Record<string, number> = {};
  const allGenreOptions: string[] = [];
  for (const g of GENRE_ORDER) {
    const count = popular.filter((item) => item.genres.includes(g)).length;
    if (count > 0) {
      allGenreOptions.push(g);
      genreCounts[g] = count;
    }
  }

  const atmosSubGenres = allGenreOptions.filter(
    (g) => !atmosSet.has(g) && atmos51.some((item) => item.genres.includes(g)),
  );

  if (existsSync(outDir)) {
    rmSync(outDir, { recursive: true, force: true });
  }
  mkdirSync(outDir, { recursive: true });

  // Ensure GitHub Pages serves filenames containing '=', '&', and '.' verbatim
  writeFileSync(path.join(outDir, '.nojekyll'), '', 'utf8');

  const manifest: StremioManifest = {
    id: ADDON_ID,
    version: ADDON_VERSION,
    name: ADDON_NAME,
    description: ADDON_DESCRIPTION,
    logo: `${baseUrl}/logo.png`,
    resources: ['catalog'],
    types: [CATALOG_TYPE],
    idPrefixes: ['tt'],
    catalogs: CATALOG_DEFS.map((def) => ({
      type: CATALOG_TYPE,
      id: def.id,
      name: def.name,
      extra: [
        {
          name: 'genre',
          isRequired: false,
          options: def.id === 'atmos-51' ? atmosSubGenres : allGenreOptions,
          optionsLimit: 1,
        },
        {
          name: 'skip',
          isRequired: false,
        },
      ],
    })),
    behaviorHints: {
      adult: false,
      p2p: false,
    },
  };
  writeJsonCompact(path.join(outDir, 'manifest.json'), manifest);

  const catalogTypeDir = path.join(outDir, 'catalog', CATALOG_TYPE);
  const catalogEntries: Array<{ id: string; items: readonly VerifiedConcert[]; options: string[] }> = [
    { id: 'popular', items: popular, options: allGenreOptions },
    { id: 'newest', items: newest, options: allGenreOptions },
    { id: 'atmos-51', items: atmos51, options: atmosSubGenres },
  ];

  let filesWritten = 0;
  for (const entry of catalogEntries) {
    const metas = entry.items.map((x) => x.meta);
    filesWritten += emitPaginatedCatalog(catalogTypeDir, entry.id, metas, null);
    for (const g of entry.options) {
      const filtered = entry.items.filter((x) => x.genres.includes(g)).map((x) => x.meta);
      filesWritten += emitPaginatedCatalog(catalogTypeDir, entry.id, filtered, g);
    }
  }

  const stats: CatalogStats = {
    version: ADDON_VERSION,
    totalConcerts: popular.length,
    atmos51Count: atmos51.length,
    atmosTrueHdCount,
    generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    baseUrl,
    manifestUrl: `${baseUrl}/manifest.json`,
    catalogType: CATALOG_TYPE,
    catalogs: CATALOG_DEFS.map((d) => ({ id: d.id, name: d.name })),
    genreCounts,
    sources,
    topPopular: popular.slice(0, 20).map((x) => ({
      id: x.meta.id,
      name: x.meta.name,
      year: x.meta.releaseInfo,
      rating: x.meta.imdbRating,
      genres: x.genres,
    })),
    topNewest: newest.slice(0, 20).map((x) => ({
      id: x.meta.id,
      name: x.meta.name,
      year: x.meta.releaseInfo,
      rating: x.meta.imdbRating,
      genres: x.genres,
    })),
  };
  writeJsonCompact(path.join(outDir, 'stats.json'), stats);

  // Copy logo
  const logoSrc = path.join(repoRoot, 'assets', 'logo.png');
  if (existsSync(logoSrc)) {
    copyFileSync(logoSrc, path.join(outDir, 'logo.png'));
  } else {
    console.warn(`  [warn] Missing logo at ${logoSrc}`);
  }

  // Copy static web assets (skip .ts sources)
  const webDir = path.join(repoRoot, 'web');
  if (existsSync(webDir)) {
    for (const file of readdirSync(webDir)) {
      const full = path.join(webDir, file);
      if (statSync(full).isFile() && !file.endsWith('.ts')) {
        copyFileSync(full, path.join(outDir, file));
      }
    }
  }

  // Copy compiled browser JS from build-web/
  const compiledWebJs = path.join(repoRoot, 'build-web', 'app.js');
  if (existsSync(compiledWebJs)) {
    copyFileSync(compiledWebJs, path.join(outDir, 'app.js'));
  } else {
    console.warn(`  [warn] Missing compiled web script at ${compiledWebJs} (run tsc -p tsconfig.web.json)`);
  }

  return { filesWritten, genreCounts };
}
