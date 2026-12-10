/** Elo for 1v1 games. K = 32: two equal players move ±16. */
export const K_FACTOR = 32;
export const DEFAULT_RATING = 1000;

export type EloOutcome = "WIN" | "LOSS" | "DRAW";

/** Chance that a player rated `rating` beats one rated `opponent`. */
export function expectedScore(rating: number, opponent: number): number {
  return 1 / (1 + 10 ** ((opponent - rating) / 400));
}

/**
 * New ratings for A and B, given A's outcome. Zero-sum: whatever A gains, B loses
 * (rounded once, so the totals stay equal).
 */
export function eloUpdate(ratingA: number, ratingB: number, outcomeA: EloOutcome, k = K_FACTOR): [number, number] {
  const scoreA = outcomeA === "WIN" ? 1 : outcomeA === "DRAW" ? 0.5 : 0;
  const delta = Math.round(k * (scoreA - expectedScore(ratingA, ratingB)));
  return [ratingA + delta, ratingB - delta];
}
