export const USER_AGENT =
  'StremioLiveConcerts/2.0 (https://github.com/diogormsf/stremio-live-concerts)';

export const ADDON_ID = 'io.github.diogormsf.liveconcerts';
export const ADDON_VERSION = '2.1.0';
export const ADDON_NAME = 'Live Concerts';
export const ADDON_DESCRIPTION =
  'Metadata-only catalog of live concert films and music festival movies with Popular, Newest, and Dolby Atmos 5.1 rows under a dedicated Concerts tab. Explicitly separates LG-compatible DD+/E-AC-3 Atmos 5.1 from TrueHD 7.1 Atmos. Streams are handled automatically by Comet, Torrentio, or MediaFusion.';

export const CATALOG_TYPE = 'concerts';
export const ITEM_TYPE = 'movie';
export const PAGE_SIZE = 100;
export const DEFAULT_BASE_URL = 'https://diogormsf.github.io/stremio-live-concerts';

export const CATALOG_DEFS = [
  { id: 'popular', name: 'Popular' },
  { id: 'newest', name: 'Newest' },
  { id: 'atmos-51', name: 'Dolby Atmos 5.1' },
] as const;

export const WIKIPEDIA_API_URL = 'https://en.wikipedia.org/w/api.php';
export const WIKIDATA_SPARQL_URL = 'https://query.wikidata.org/sparql';
export const WIKIDATA_API_URL = 'https://www.wikidata.org/w/api.php';
export const IMDB_BASICS_URL = 'https://datasets.imdbws.com/title.basics.tsv.gz';
export const IMDB_RATINGS_URL = 'https://datasets.imdbws.com/title.ratings.tsv.gz';
export const CINEMETA_META_URL = 'https://v3-cinemeta.strem.io/meta/movie/';
export const TORRENTIO_STREAM_URL = 'https://torrentio.strem.fun/stream/movie/';

export const WIKIPEDIA_CATEGORIES = [
  'Category:Concert_films',
  'Category:3D_concert_films',
  'Category:Documentary_films_about_music_festivals',
  'Category:Live_video_albums',
  'Category:1970s_live_video_albums',
  'Category:1980s_live_video_albums',
  'Category:1990s_live_video_albums',
  'Category:2000s_live_video_albums',
  'Category:2010s_live_video_albums',
  'Category:2020s_live_video_albums',
  'Category:MTV_Unplugged_albums',
] as const;

export const WIKIPEDIA_EXCLUDE_CATEGORIES = [
  'Category:Stand-up_comedy_specials_and_films',
] as const;

export const CONCERT_FILM_QID = 'Q430525';
export const STANDUP_QIDS = new Set(['Q145806', 'Q115555177', 'Q19684520']);
export const BIOPIC_QID = 'Q645928';

export const ALLOWED_IMDB_TYPES = new Set(['movie', 'tvMovie', 'tvSpecial', 'video']);
export const MIN_RUNTIME_MINUTES = 25;
export const DISCOVERY_MIN_RUNTIME_MINUTES = 35;
export const DISCOVERY_MIN_VOTES = 20;
export const DISCOVERY_UNKNOWN_RUNTIME_MOVIE_MIN_VOTES = 100;

export const DISCOVERY_EXCLUDED_IMDB_GENRES = new Set([
  'Comedy',
  'Horror',
  'Action',
  'Thriller',
  'Sci-Fi',
  'Crime',
  'Romance',
  'Drama',
  'Mystery',
  'Fantasy',
  'Adventure',
  'Animation',
  'Family',
  'Western',
  'War',
  'Sport',
  'News',
  'Talk-Show',
  'Reality-TV',
  'Game-Show',
]);

export const IMDB_ID_RE = /^tt\d{5,9}$/;
export const URL_SAFE_GENRE_RE = /^[A-Za-z0-9.-]+$/;

export const STANDUP_TEXT_RE = /\b(stand-?up|comedy special|live comedy)\b/i;

export const VIDEO_COMPILATION_RE =
  /\b(greatest hits videos?|music videos?|video collection|videography|complete videos?|video anthology|promo videos?)\b/i;

export const CONCERT_TITLE_POSITIVE_RE =
  /(\blive\s+(?:at|in|from|on|@)\b|\bin\s+concert\b|\bmtv\s+unplugged\b|\bunplugged\b|\bworld\s+tour\b|\bstadium\s+tour\b|\bconcert\s+film\b|\bconcert\s+tour\b|\bconcert\s+movie\b|\btour\s+(?:film|movie)\b|\bthe\s+eras\s+tour\b|\blive\s+tour\b|\blive\s+concert\b|:\s*live\b|\blive\s+(?:19|20)\d{2}\b|\blive\s+on\s+stage\b|\bfrom\s+the\s+basement\b|\bstorytellers\b|\brock\s+in\s+rio\b|\blive\s+aid\b|\bperformance\s+at\b|\b(?:wembley|budokan|red\s+rocks|madison\s+square\s+garden|royal\s+albert\s+hall|montreux|pompeii|slane\s+castle|donington|knebworth|earls\s+court|glastonbury|woodstock|coachella|carnegie\s+hall)\b)/i;

export const CONCERT_TITLE_NEGATIVE_RE =
  /(\bmaking\s+of\b|\bbehind\s+the\s+scenes\b|\beurovision\b|\bawards?\s+show\b|\bamerican\s+idol\b|\bthe\s+voice\b|\bx\s+factor\b|\bmusic\s+videos?\b|\bgreatest\s+hits\b|\baward\s+ceremony\b|\bmtv\s+video\s+music\s+awards\b|\bgrammy\s+awards\b|\bbrit\s+awards\b|\bkaraoke\b|\blive\s+session\s+podcast\b)/i;

export const FESTIVAL_TEXT_RE =
  /\b(music festival|festival|woodstock|coachella|glastonbury|lollapalooza|live aid|monterey pop|wacken|download festival|reading festival|isle of wight|rock in rio)\b/i;

export const ATMOS_GENRE_ORDER = ['Atmos-5.1', 'Atmos-TrueHD'] as const;

export const MUSIC_GENRE_ORDER = [
  'Rock',
  'Pop',
  'Metal',
  'Hip-Hop',
  'Electronic',
  'Jazz',
  'Classical',
  'Country',
  'Festival',
] as const;

export const DECADE_ORDER = [
  '2020s',
  '2010s',
  '2000s',
  '1990s',
  '1980s',
  '1970s',
  'Classic',
] as const;

export const GENRE_ORDER = [...ATMOS_GENRE_ORDER, ...MUSIC_GENRE_ORDER, ...DECADE_ORDER] as const;

export const GENRE_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  [
    'Metal',
    /\b(heavy metal|thrash metal|death metal|black metal|doom metal|nu metal|speed metal|power metal|progressive metal|metalcore|symphonic metal|metal|hardcore punk)\b/i,
  ],
  [
    'Hip-Hop',
    /\b(hip[- ]?hop|rap|trap|gangsta rap|boom bap|grime|drill|east coast hip hop|west coast hip hop)\b/i,
  ],
  [
    'Electronic',
    /\b(electronic|edm|techno|house music|trance|dubstep|synth[- ]?pop|electro|drum and bass|ambient|electronica|idm|rave|trip[- ]?hop|big beat|eurodance)\b/i,
  ],
  [
    'Jazz',
    /\b(jazz|blues|bebop|swing|soul|funk|r&b|rhythm and blues|gospel|big band|bossa nova|neo soul|motown)\b/i,
  ],
  [
    'Classical',
    /\b(classical|opera|symphony|symphonic|orchestra|orchestral|chamber music|choral|baroque|concerto|philharmonic|recital|ballet|film score|soundtrack)\b/i,
  ],
  [
    'Country',
    /\b(country|bluegrass|folk|americana|alt-country|country rock|singer-songwriter|roots rock)\b/i,
  ],
  [
    'Rock',
    /\b(rock|punk|grunge|alternative rock|indie rock|hard rock|classic rock|progressive rock|psychedelic rock|post-punk|new wave|britpop|shoegaze|garage rock|art rock|glam rock|soft rock|pop rock|blues rock|arena rock)\b/i,
  ],
  [
    'Pop',
    /\b(pop|k-pop|j-pop|dance-pop|teen pop|electropop|disco|europop|mandopop|cantopop|art pop|indie pop|synthpop)\b/i,
  ],
  [
    'Festival',
    /\b(music festival|festival|woodstock|coachella|glastonbury|lollapalooza|monterey pop|live aid|wacken|download festival|reading festival|isle of wight|rock in rio)\b/i,
  ],
];

export const CINEMETA_CONCURRENCY = 16;
export const WIKIDATA_SPARQL_BATCH_SIZE = 100;
export const WIKIDATA_ENTITY_BATCH_SIZE = 50;
export const WIKIPEDIA_TITLE_BATCH_SIZE = 50;
export const WIKIPEDIA_EXTLINK_BATCH_SIZE = 50;
export const IMDB_CACHE_MAX_AGE_HOURS = 48;

export const ATMOS_CONCURRENCY = 1;
export const ATMOS_REQUEST_DELAY_MS = 1350;
export const ATMOS_CACHE_MAX_AGE_DAYS = 30;
export const ATMOS_CIRCUIT_BREAKER_THRESHOLD = 5;
export const DEFAULT_MAX_ATMOS_PROBES = 120;
export const DEFAULT_ATMOS_CACHE_PATH = 'data/atmos-cache.json';
