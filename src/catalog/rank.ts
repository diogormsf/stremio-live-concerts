import type { VerifiedConcert } from '../types.js';

export function computePopularScore(rating: number | null, votes: number): number {
  const rVal = rating ?? 6.5;
  const bayesian = (votes / (votes + 500)) * rVal + (500 / (votes + 500)) * 6.5;
  return bayesian + 0.35 * Math.log10(votes + 1);
}

export function rankPopular(items: readonly VerifiedConcert[]): VerifiedConcert[] {
  return [...items].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.votes !== a.votes) return b.votes - a.votes;
    const ay = a.year ?? 0;
    const by = b.year ?? 0;
    if (by !== ay) return by - ay;
    return a.nameSort.localeCompare(b.nameSort);
  });
}

export function rankNewest(
  items: readonly VerifiedConcert[],
  currentYear = new Date().getUTCFullYear(),
): VerifiedConcert[] {
  return [...items].sort((a, b) => {
    const ay = a.year !== null && a.year <= currentYear ? a.year : 0;
    const by = b.year !== null && b.year <= currentYear ? b.year : 0;
    if (by !== ay) return by - ay;
    if (b.score !== a.score) return b.score - a.score;
    if (b.votes !== a.votes) return b.votes - a.votes;
    return a.nameSort.localeCompare(b.nameSort);
  });
}
