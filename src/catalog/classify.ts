import { FESTIVAL_TEXT_RE, GENRE_ORDER, GENRE_PATTERNS, MUSIC_GENRE_ORDER } from '../config.js';
import type { CandidateRecord } from '../types.js';
import { getDecadeTag } from '../utils/text.js';

export interface ClassifyInput {
  title: string;
  description: string;
  wikiCats: Set<string>;
  primaryWdLabels: Set<string>;
  fallbackWdLabels: Set<string>;
  year: number | null;
}

const MUSIC_GENRE_SET = new Set<string>(MUSIC_GENRE_ORDER);

function matchMusicGenres(blob: string): Set<string> {
  const tags = new Set<string>();
  if (!blob) return tags;
  for (const [tag, pattern] of GENRE_PATTERNS) {
    if (pattern.test(blob)) {
      tags.add(tag);
    }
  }
  return tags;
}

export function candidateHasMusicGenre(cand: CandidateRecord): boolean {
  if (cand.wikiCats.has('Category:Documentary_films_about_music_festivals')) return true;
  const wdBlob = Array.from(cand.wdGenreLabels).join(' | ');
  if (matchMusicGenres(wdBlob).size > 0) return true;
  const textBlob = `${cand.wdLabel} ${cand.wdDesc}`;
  if (matchMusicGenres(textBlob).size > 0) return true;
  return false;
}

export function classifyConcertGenres(input: ClassifyInput): string[] {
  const tags = new Set<string>();

  if (input.wikiCats.has('Category:Documentary_films_about_music_festivals')) {
    tags.add('Festival');
  }

  // Primary signal: direct Wikidata P136, performer P175->P136, main-subject P921->P136
  const primaryBlob = Array.from(input.primaryWdLabels).join(' | ');
  for (const tag of matchMusicGenres(primaryBlob)) {
    tags.add(tag);
  }

  // Secondary signal: title + description
  const textBlob = `${input.title} ${input.description}`;
  if (FESTIVAL_TEXT_RE.test(textBlob)) {
    tags.add('Festival');
  }
  for (const [tag, pattern] of GENRE_PATTERNS) {
    if (tag !== 'Festival' && !tags.has(tag) && pattern.test(textBlob)) {
      tags.add(tag);
    }
  }

  // Tertiary fallback: cast P161->P136 only if no music genre matched yet
  const hasMusicTag = Array.from(tags).some((t) => MUSIC_GENRE_SET.has(t));
  if (!hasMusicTag && input.fallbackWdLabels.size > 0) {
    const fallbackBlob = Array.from(input.fallbackWdLabels).join(' | ');
    for (const tag of matchMusicGenres(fallbackBlob)) {
      tags.add(tag);
    }
  }

  const decade = getDecadeTag(input.year);
  if (decade) tags.add(decade);

  return GENRE_ORDER.filter((g) => tags.has(g));
}
