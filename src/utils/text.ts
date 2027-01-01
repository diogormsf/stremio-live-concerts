export function extractYear(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 1900 && value <= 2100 ? value : null;
  }
  const match = /\b(19\d{2}|20\d{2})\b/.exec(value);
  return match ? Number(match[1]) : null;
}

export function truncateText(text: string, maxLen = 260): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  let cut = clean.lastIndexOf(' ', maxLen - 1);
  if (cut <= 40) cut = maxLen - 1;
  return clean.slice(0, cut).replace(/[ ,;:-]+$/, '') + '…';
}

export function upgradePosterUrl(url: string): string {
  let out = url.trim();
  if (out.startsWith('http://')) {
    out = 'https://' + out.slice('http://'.length);
  }
  if (out.includes('images.metahub.space/poster/small/')) {
    out = out.replace('images.metahub.space/poster/small/', 'images.metahub.space/poster/medium/');
  }
  return out;
}

export function normalizeUrlParam(value: string): string {
  return encodeURIComponent(value);
}

export function getDecadeTag(year: number | null): string | null {
  if (year === null) return null;
  if (year >= 2020) return '2020s';
  if (year >= 2010) return '2010s';
  if (year >= 2000) return '2000s';
  if (year >= 1990) return '1990s';
  if (year >= 1980) return '1980s';
  if (year >= 1970) return '1970s';
  return 'Classic';
}
