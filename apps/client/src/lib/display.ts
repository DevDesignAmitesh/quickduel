import type { GameModeName, Rating } from "./api/types";

/** How each game mode looks on the dashboard (the API sends only the data). */
export const gameModeDisplay: Record<GameModeName, { title: string; subtitle: string; color: string }> = {
  SPRINT_DUEL: { title: "Sprint Duel", subtitle: "Quick-fire math duel", color: "bg-brand-yellow" },
  FASTEST_FINGERS_DUELS: { title: "Fastest Fingers", subtitle: "First to the answer wins", color: "bg-brand-sky" },
  MIND_SNAP_DUELS: { title: "Mind Snap", subtitle: "Memory duel", color: "bg-brand-violet" },
};

export const DEFAULT_RATING = 1000;

/** The user's rating in one mode (default before their first game). */
export const modeRating = (ratings: Rating[], mode: GameModeName) => {
  const r = ratings.find((x) => x.mode === mode);
  return { rating: r?.rating ?? DEFAULT_RATING, gamesPlayed: r?.gamesPlayed ?? 0 };
};

/** Rating shown next to the username: the sprint duel one. */
export const headerRating = (ratings: Rating[]) => modeRating(ratings, "SPRINT_DUEL").rating;
