export type CatalogId = 'popular' | 'newest';

export interface CandidateRecord {
  imdbId: string;
  qids: Set<string>;
  wikiCats: Set<string>;
  genreQids: Set<string>;
  p31Ids: Set<string>;
  wdLabel: string;
  wdDesc: string;
  wdYear: number | null;
  wdGenreLabels: Set<string>;
  wdFallbackGenreLabels: Set<string>;
  isExplicitConcert: boolean;
  fromImdbDiscovery: boolean;
}

export interface ImdbBasicRecord {
  tconst: string;
  titleType: string;
  primaryTitle: string;
  isAdult: string;
  startYear: number | null;
  runtimeMinutes: number | null;
  genres: string[];
}

export interface ImdbRatingRecord {
  averageRating: number;
  numVotes: number;
}

export interface VerifiedConcert {
  meta: StremioMetaPreview;
  score: number;
  votes: number;
  rating: number | null;
  year: number | null;
  nameSort: string;
  genres: string[];
  isExplicitConcert: boolean;
}

export interface StremioMetaPreview {
  id: string;
  type: 'movie';
  name: string;
  poster: string;
  posterShape: 'poster';
  releaseInfo?: string;
  imdbRating?: string;
  description?: string;
  genres?: string[];
  background?: string;
}

export interface StremioCatalogExtra {
  name: 'genre' | 'skip';
  isRequired: boolean;
  options?: string[];
  optionsLimit?: number;
}

export interface StremioManifestCatalog {
  type: string;
  id: string;
  name: string;
  extra: StremioCatalogExtra[];
}

export interface StremioManifest {
  id: string;
  version: string;
  name: string;
  description: string;
  logo: string;
  resources: string[];
  types: string[];
  idPrefixes: string[];
  catalogs: StremioManifestCatalog[];
  behaviorHints: {
    adult: boolean;
    p2p: boolean;
  };
}

export interface CatalogStats {
  version: string;
  totalConcerts: number;
  generatedAt: string;
  baseUrl: string;
  manifestUrl: string;
  catalogType: string;
  catalogs: Array<{ id: string; name: string }>;
  genreCounts: Record<string, number>;
  sources: {
    wikipediaQids: number;
    wikipediaDirectImdbIds: number;
    wikidataSparqlQids: number;
    wikidataCandidates: number;
    imdbDiscovered: number;
    imdbFilteredTotal: number;
    cinemetaVerified: number;
    genreEnrichedItems: number;
  };
  topPopular: Array<{
    id: string;
    name: string;
    year?: string;
    rating?: string;
    genres: string[];
  }>;
  topNewest: Array<{
    id: string;
    name: string;
    year?: string;
    rating?: string;
    genres: string[];
  }>;
}

export interface CinemetaMetaResponse {
  meta?: {
    id?: string;
    type?: string;
    name?: string;
    poster?: string;
    background?: string;
    description?: string;
    releaseInfo?: string | number;
    year?: string | number;
    imdbRating?: string | number;
    genres?: string[];
  } | null;
}
