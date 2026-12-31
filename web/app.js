(() => {
  'use strict';

  const FALLBACK_MANIFEST_URL = 'https://diogormsf.github.io/stremio-live-concerts/manifest.json';

  function resolveManifestUrl() {
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      const basePath = window.location.pathname.replace(/[^/]*$/, '');
      return `${window.location.origin}${basePath}manifest.json`;
    }
    return FALLBACK_MANIFEST_URL;
  }

  function setupInstallLinks() {
    const manifestUrl = resolveManifestUrl();
    const input = document.getElementById('manifest-url');
    const appBtn = document.getElementById('install-app-btn');
    const webBtn = document.getElementById('install-web-btn');

    if (input) input.value = manifestUrl;
    if (appBtn) {
      appBtn.href = manifestUrl.replace(/^https?:\/\//, 'stremio://');
    }
    if (webBtn) {
      webBtn.href = `https://web.stremio.com/#/addons?addon=${encodeURIComponent(manifestUrl)}`;
    }
  }

  // Copy button following Invoker Commands + accessible live region feedback
  const copyTimers = new WeakMap();
  let lastMessage = '';

  function legacyCopy(text) {
    const previousFocus = document.activeElement;
    const field = Object.assign(document.createElement('textarea'), { value: text });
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

  function reportCopy(button, ok) {
    const tip = button.nextElementSibling;
    clearTimeout(copyTimers.get(button));
    button.removeAttribute('data-copied');
    button.removeAttribute('data-failed');
    let message = ok ? 'Copied' : 'Copy failed';
    if (message === lastMessage) message += '\u00A0';
    lastMessage = message;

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

  async function copyFromTarget(button, target) {
    const text = target.matches('input, textarea') ? target.value : target.innerText.trim();
    if (!text) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else if (!legacyCopy(text)) {
        throw new Error('Copy failed');
      }
      reportCopy(button, true);
    } catch {
      if (legacyCopy(text)) {
        reportCopy(button, true);
      } else {
        reportCopy(button, false);
      }
    }
  }

  if ('CommandEvent' in window) {
    document.addEventListener(
      'command',
      (event) => {
        if (event.command === '--copy') {
          copyFromTarget(event.source, event.target);
        }
      },
      true,
    );
  } else {
    document.addEventListener('click', (event) => {
      if (event.defaultPrevented) return;
      const button = event.target.closest('button[command="--copy"]');
      if (!button) return;
      const target = document.getElementById(button.getAttribute('commandfor'));
      if (target) copyFromTarget(button, target);
    });
  }

  // Catalog preview state
  const grid = document.getElementById('poster-grid');
  const statusEl = document.getElementById('catalog-status');
  const filterBar = document.getElementById('filter-bar');
  const searchInput = document.getElementById('search-input');
  const statTotal = document.getElementById('stat-total');
  const statGenres = document.getElementById('stat-genres');
  const statUpdated = document.getElementById('stat-updated');

  let activeGenre = '';
  let loadedMetas = [];
  let genreCounts = {};

  function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toISOString().slice(0, 10);
  }

  function renderCards(items) {
    if (!grid) return;
    grid.textContent = '';

    if (!items.length) {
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

      const meta = document.createElement('div');
      meta.className = 'card-meta';

      const title = document.createElement('h3');
      title.className = 'card-title';
      title.textContent = item.name;

      const sub = document.createElement('p');
      sub.className = 'card-sub';

      const yearSpan = document.createElement('span');
      yearSpan.textContent = item.releaseInfo || 'Live Concert';
      sub.append(yearSpan);

      if (item.imdbRating) {
        const ratingSpan = document.createElement('span');
        ratingSpan.className = 'rating-badge';
        ratingSpan.textContent = `★ ${item.imdbRating}`;
        sub.append(ratingSpan);
      }

      meta.append(title, sub);
      article.append(img, meta);
      anchor.append(article);
      frag.append(anchor);
    }
    grid.append(frag);
  }

  function applySearch() {
    const query = (searchInput?.value || '').trim().toLowerCase();
    const filtered = query
      ? loadedMetas.filter((m) => (m.name || '').toLowerCase().includes(query))
      : loadedMetas;
    renderCards(filtered);
    if (statusEl) {
      const label = activeGenre ? `${activeGenre}` : 'All Live Concerts';
      const totalForFilter = activeGenre ? genreCounts[activeGenre] : Number(statTotal?.textContent) || loadedMetas.length;
      if (query) {
        statusEl.textContent = `Showing ${filtered.length} match${filtered.length === 1 ? '' : 'es'} for "${query}" in ${label}.`;
      } else if (totalForFilter > loadedMetas.length) {
        statusEl.textContent = `Showing top ${loadedMetas.length} of ${totalForFilter} concerts in ${label} (Stremio paginates the rest).`;
      } else {
        statusEl.textContent = `Showing ${loadedMetas.length} concert${loadedMetas.length === 1 ? '' : 's'} in ${label}.`;
      }
    }
  }

  async function loadCatalog(genre) {
    activeGenre = genre;
    if (statusEl) statusEl.textContent = 'Loading concerts…';

    const path = genre
      ? `./catalog/movie/live-concerts/genre=${encodeURIComponent(genre)}.json`
      : './catalog/movie/live-concerts.json';

    try {
      const resp = await fetch(path);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      loadedMetas = Array.isArray(data.metas) ? data.metas : [];
      applySearch();
    } catch (err) {
      loadedMetas = [];
      if (statusEl) statusEl.textContent = `Could not load catalog preview (${err.message}).`;
      renderCards([]);
    }
  }

  function buildFilterPills(options) {
    if (!filterBar) return;
    filterBar.textContent = '';

    const makePill = (label, value, count) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill' + (value === activeGenre ? ' is-active' : '');
      btn.dataset.genre = value;
      btn.setAttribute('aria-pressed', value === activeGenre ? 'true' : 'false');
      btn.textContent = typeof count === 'number' ? `${label} (${count})` : label;
      btn.addEventListener('click', () => {
        for (const el of filterBar.querySelectorAll('.pill')) {
          const selected = el === btn;
          el.classList.toggle('is-active', selected);
          el.setAttribute('aria-pressed', selected ? 'true' : 'false');
        }
        loadCatalog(value);
      });
      return btn;
    };

    const totalAll = Object.keys(genreCounts).length ? Number(statTotal?.textContent) || undefined : undefined;
    filterBar.append(makePill('All', '', totalAll));
    for (const opt of options) {
      filterBar.append(makePill(opt, opt, genreCounts[opt]));
    }
  }

  async function init() {
    setupInstallLinks();
    searchInput?.addEventListener('input', applySearch);

    let genreOptions = [];
    try {
      const [statsResp, manifestResp] = await Promise.all([
        fetch('./stats.json'),
        fetch('./manifest.json'),
      ]);
      if (statsResp.ok) {
        const stats = await statsResp.json();
        genreCounts = stats.genreCounts || {};
        if (statTotal) statTotal.textContent = String(stats.totalConcerts ?? '—');
        if (statGenres) statGenres.textContent = String(Object.keys(genreCounts).length);
        if (statUpdated) statUpdated.textContent = formatDate(stats.generatedAt);
      }
      if (manifestResp.ok) {
        const manifest = await manifestResp.json();
        const extra = manifest?.catalogs?.[0]?.extra || [];
        const genreExtra = extra.find((e) => e.name === 'genre');
        if (genreExtra && Array.isArray(genreExtra.options)) {
          genreOptions = genreExtra.options;
        }
      }
    } catch {
      // Non-fatal: still load default catalog preview
    }

    buildFilterPills(genreOptions);
    await loadCatalog('');
  }

  init();
})();
