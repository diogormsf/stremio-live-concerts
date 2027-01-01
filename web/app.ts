interface MetaPreview {
  id: string;
  type: string;
  name: string;
  poster: string;
  releaseInfo?: string;
  imdbRating?: string;
  genres?: string[];
}

interface CatalogStatsPayload {
  totalConcerts?: number;
  atmos51Count?: number;
  atmosTrueHdCount?: number;
  generatedAt?: string;
  catalogType?: string;
  genreCounts?: Record<string, number>;
}

interface ManifestPayload {
  types?: string[];
  catalogs?: Array<{
    type?: string;
    id?: string;
    extra?: Array<{ name?: string; options?: string[] }>;
  }>;
}

interface InvokerCommandEvent extends Event {
  command: string;
  source: HTMLElement | null;
  target: EventTarget | null;
}

const FALLBACK_MANIFEST_URL = 'https://diogormsf.github.io/stremio-live-concerts/manifest.json';

function resolveManifestUrl(): string {
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    const basePath = window.location.pathname.replace(/[^/]*$/, '');
    return `${window.location.origin}${basePath}manifest.json`;
  }
  return FALLBACK_MANIFEST_URL;
}

function setupInstallLinks(): void {
  const manifestUrl = resolveManifestUrl();
  const input = document.getElementById('manifest-url') as HTMLInputElement | null;
  const appBtn = document.getElementById('install-app-btn') as HTMLAnchorElement | null;
  const webBtn = document.getElementById('install-web-btn') as HTMLAnchorElement | null;

  if (input) input.value = manifestUrl;
  if (appBtn) appBtn.href = manifestUrl.replace(/^https?:\/\//, 'stremio://');
  if (webBtn) webBtn.href = `https://web.stremio.com/#/addons?addon=${encodeURIComponent(manifestUrl)}`;
}

// Copy button with Invoker Commands + fallback + accessible live region
const copyTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
let lastCopyMessage = '';

function legacyCopy(text: string): boolean {
  const previousFocus = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

function reportCopy(button: HTMLElement, ok: boolean): void {
  const tip = button.nextElementSibling as HTMLElement | null;
  const existing = copyTimers.get(button);
  if (existing) clearTimeout(existing);

  button.removeAttribute('data-copied');
  button.removeAttribute('data-failed');

  let message = ok ? 'Copied' : 'Copy failed';
  if (message === lastCopyMessage) message += '\u00A0';
  lastCopyMessage = message;

  if (tip) tip.textContent = '';
  void button.offsetWidth;
  button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
  requestAnimationFrame(() => {
    if (tip) tip.textContent = message;
  });

  copyTimers.set(
    button,
    setTimeout(() => {
      button.removeAttribute('data-copied');
      button.removeAttribute('data-failed');
      if (tip) tip.textContent = '';
    }, 2000),
  );
}

async function copyFromTarget(button: HTMLElement, target: HTMLElement): Promise<void> {
  const text =
    target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
      ? target.value
      : target.innerText.trim();
  if (!text) return;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      reportCopy(button, true);
      return;
    }
    reportCopy(button, legacyCopy(text));
  } catch {
    reportCopy(button, legacyCopy(text));
  }
}

if ('CommandEvent' in window) {
  document.addEventListener(
    'command',
    (event) => {
      const cmdEvent = event as InvokerCommandEvent;
      if (cmdEvent.command === '--copy' && cmdEvent.source && cmdEvent.target instanceof HTMLElement) {
        void copyFromTarget(cmdEvent.source, cmdEvent.target);
      }
    },
    true,
  );
} else {
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented) return;
    const origin = event.target as HTMLElement | null;
    const button = origin?.closest<HTMLButtonElement>('button[command="--copy"]');
    if (!button) return;
    const targetId = button.getAttribute('commandfor');
    if (!targetId) return;
    const target = document.getElementById(targetId);
    if (target) void copyFromTarget(button, target);
  });
}

// Catalog preview state
type PreviewCatalogId = 'popular' | 'newest' | 'atmos-51';

const grid = document.getElementById('poster-grid');
const statusEl = document.getElementById('catalog-status');
const filterBar = document.getElementById('filter-bar');
const searchInput = document.getElementById('search-input') as HTMLInputElement | null;
const statTotal = document.getElementById('stat-total');
const statAtmos51 = document.getElementById('stat-atmos51');
const statGenres = document.getElementById('stat-genres');
const statUpdated = document.getElementById('stat-updated');

let catalogType = 'concerts';
let activeCatalogId: PreviewCatalogId = 'popular';
let activeGenre = '';
let totalConcerts = 0;
let atmos51Total = 0;
let loadedMetas: MetaPreview[] = [];
let genreCounts: Record<string, number> = {};

function formatDate(iso: string | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toISOString().slice(0, 10);
}

function renderCards(items: readonly MetaPreview[]): void {
  if (!grid) return;
  grid.textContent = '';

  if (items.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No matching live concerts in this view.';
    grid.append(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const item of items) {
    const anchor = document.createElement('a');
    anchor.className = 'card-anchor';
    anchor.href = `https://www.imdb.com/title/${encodeURIComponent(item.id)}/`;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';

    const article = document.createElement('article');
    article.className = 'card';

    const img = document.createElement('img');
    img.src = item.poster;
    img.alt = `${item.name} poster`;
    img.loading = 'lazy';
    img.decoding = 'async';
    article.append(img);

    const genres = Array.isArray(item.genres) ? item.genres : [];
    if (genres.includes('Atmos-5.1')) {
      const badge = document.createElement('span');
      badge.className = 'audio-badge audio-badge--atmos51';
      badge.textContent = 'Atmos 5.1';
      article.append(badge);
    } else if (genres.includes('Atmos-TrueHD')) {
      const badge = document.createElement('span');
      badge.className = 'audio-badge audio-badge--truehd';
      badge.textContent = 'TrueHD 7.1';
      article.append(badge);
    }

    const meta = document.createElement('div');
    meta.className = 'card-meta';

    const title = document.createElement('h3');
    title.className = 'card-title';
    title.textContent = item.name;

    const sub = document.createElement('p');
    sub.className = 'card-sub';

    const yearSpan = document.createElement('span');
    yearSpan.textContent = item.releaseInfo ?? 'Live Concert';
    sub.append(yearSpan);

    if (item.imdbRating) {
      const ratingSpan = document.createElement('span');
      ratingSpan.className = 'rating-badge';
      ratingSpan.textContent = `★ ${item.imdbRating}`;
      sub.append(ratingSpan);
    }

    meta.append(title, sub);
    article.append(meta);
    anchor.append(article);
    frag.append(anchor);
  }
  grid.append(frag);
}

function getCatalogLabel(id: PreviewCatalogId): string {
  if (id === 'newest') return 'Newest';
  if (id === 'atmos-51') return 'Dolby Atmos 5.1';
  return 'Popular';
}

function applySearch(): void {
  const query = (searchInput?.value ?? '').trim().toLowerCase();
  const filtered = query
    ? loadedMetas.filter((m) => m.name.toLowerCase().includes(query))
    : loadedMetas;

  renderCards(filtered);
  if (!statusEl) return;

  const sortLabel = getCatalogLabel(activeCatalogId);
  const scope = activeGenre ? `${sortLabel} · ${activeGenre}` : `${sortLabel} · All Concerts`;
  const catalogBaseTotal = activeCatalogId === 'atmos-51' ? atmos51Total : totalConcerts;
  const totalForFilter = activeGenre ? (genreCounts[activeGenre] ?? loadedMetas.length) : catalogBaseTotal || loadedMetas.length;

  if (query) {
    statusEl.textContent = `Showing ${filtered.length} match${filtered.length === 1 ? '' : 'es'} for "${query}" in ${scope}.`;
  } else if (activeCatalogId !== 'atmos-51' && totalForFilter > loadedMetas.length) {
    statusEl.textContent = `Showing first ${loadedMetas.length} of ${totalForFilter} concerts in ${scope} (Stremio paginates the rest).`;
  } else if (activeCatalogId === 'atmos-51' && !activeGenre && totalForFilter > loadedMetas.length) {
    statusEl.textContent = `Showing first ${loadedMetas.length} of ${totalForFilter} Dolby Atmos 5.1 concerts (Stremio paginates the rest).`;
  } else {
    statusEl.textContent = `Showing ${loadedMetas.length} concert${loadedMetas.length === 1 ? '' : 's'} in ${scope}.`;
  }
}

async function loadCatalog(genre: string): Promise<void> {
  activeGenre = genre;
  if (statusEl) statusEl.textContent = 'Loading concerts…';

  const basePath = `./catalog/${encodeURIComponent(catalogType)}/${encodeURIComponent(activeCatalogId)}`;
  const url = genre ? `${basePath}/genre=${encodeURIComponent(genre)}.json` : `${basePath}.json`;

  try {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = (await resp.json()) as { metas?: MetaPreview[] };
    loadedMetas = Array.isArray(data.metas) ? data.metas : [];
    applySearch();
  } catch (err) {
    loadedMetas = [];
    const msg = err instanceof Error ? err.message : String(err);
    if (statusEl) statusEl.textContent = `Could not load catalog preview (${msg}).`;
    renderCards([]);
  }
}

function buildFilterPills(options: readonly string[]): void {
  if (!filterBar) return;
  filterBar.textContent = '';

  const makePill = (label: string, value: string, count?: number): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pill' + (value === activeGenre ? ' is-active' : '');
    btn.dataset.genre = value;
    btn.setAttribute('aria-pressed', value === activeGenre ? 'true' : 'false');
    btn.textContent = typeof count === 'number' ? `${label} (${count})` : label;
    btn.addEventListener('click', () => {
      for (const el of filterBar.querySelectorAll<HTMLButtonElement>('.pill')) {
        const selected = el === btn;
        el.classList.toggle('is-active', selected);
        el.setAttribute('aria-pressed', selected ? 'true' : 'false');
      }
      void loadCatalog(value);
    });
    return btn;
  };

  filterBar.append(makePill('All', '', totalConcerts || undefined));
  for (const opt of options) {
    filterBar.append(makePill(opt, opt, genreCounts[opt]));
  }
}

function bindCatalogSwitch(): void {
  const buttons = document.querySelectorAll<HTMLButtonElement>('.switch-btn');
  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      const raw = btn.dataset.catalog;
      const target: PreviewCatalogId =
        raw === 'newest' ? 'newest' : raw === 'atmos-51' ? 'atmos-51' : 'popular';
      if (target === activeCatalogId) return;
      activeCatalogId = target;
      for (const other of buttons) {
        const selected = other === btn;
        other.classList.toggle('is-active', selected);
        other.setAttribute('aria-pressed', selected ? 'true' : 'false');
      }
      // Reset redundant Atmos genre filter when entering the Atmos 5.1 catalog
      if (activeCatalogId === 'atmos-51' && (activeGenre === 'Atmos-5.1' || activeGenre === 'Atmos-TrueHD')) {
        activeGenre = '';
        if (filterBar) {
          for (const el of filterBar.querySelectorAll<HTMLButtonElement>('.pill')) {
            const selected = el.dataset.genre === '';
            el.classList.toggle('is-active', selected);
            el.setAttribute('aria-pressed', selected ? 'true' : 'false');
          }
        }
      }
      void loadCatalog(activeGenre);
    });
  }
}

async function init(): Promise<void> {
  setupInstallLinks();
  bindCatalogSwitch();
  searchInput?.addEventListener('input', applySearch);

  let genreOptions: string[] = [];
  try {
    const [statsResp, manifestResp] = await Promise.all([
      fetch('./stats.json'),
      fetch('./manifest.json'),
    ]);
    if (statsResp.ok) {
      const stats = (await statsResp.json()) as CatalogStatsPayload;
      genreCounts = stats.genreCounts ?? {};
      totalConcerts = stats.totalConcerts ?? 0;
      atmos51Total = stats.atmos51Count ?? 0;
      if (stats.catalogType) catalogType = stats.catalogType;
      if (statTotal) statTotal.textContent = totalConcerts > 0 ? String(totalConcerts) : '—';
      if (statAtmos51) statAtmos51.textContent = atmos51Total > 0 ? String(atmos51Total) : '0';
      if (statGenres) statGenres.textContent = String(Object.keys(genreCounts).length);
      if (statUpdated) statUpdated.textContent = formatDate(stats.generatedAt);
    }
    if (manifestResp.ok) {
      const manifest = (await manifestResp.json()) as ManifestPayload;
      if (manifest.types?.[0]) catalogType = manifest.types[0];
      const extra = manifest.catalogs?.[0]?.extra ?? [];
      const genreExtra = extra.find((e) => e.name === 'genre');
      if (genreExtra && Array.isArray(genreExtra.options)) {
        genreOptions = genreExtra.options;
      }
    }
  } catch {
    // Non-fatal: still load default preview
  }

  buildFilterPills(genreOptions);
  await loadCatalog('');
}

void init();
