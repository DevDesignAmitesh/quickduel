import type { GameCategory, GameModeName, Rating } from "./api/types";

/** How each game mode looks on the dashboard (the API sends only the data). */
export const gameModeDisplay: Record<
  GameModeName,
  {
    title: string;
    subtitle: string;
    image: string;
    bgColor: string;
    /** "scene": full-card illustration; "icon": small art pinned bottom-right. */
    imageStyle: "scene" | "icon";
  }
> = {
  SPRINT_DUEL: {
    title: "SPRINT DUEL",
    subtitle: "Quick-fire math duel",
    image: "/game-1.png",
    bgColor: "bg-blue-500",
    imageStyle: "scene",
  },
  FASTEST_FINGERS_DUELS: {
    title: "FASTEST FINGERS",
    subtitle: "First to the answer wins",
    image: "/math.png",
    bgColor: "bg-orange-500",
    imageStyle: "icon",
  },
  MIND_SNAP_DUELS: {
    title: "MIND SNAP",
    subtitle: "Memory duel",
    image: "/memory.png",
    bgColor: "bg-purple-600",
    imageStyle: "icon",
  },
};

/** Rating tiles in the sidebar, one per category. */
export const ratingCategories: { category: GameCategory; label: string; image: string }[] = [
  { category: "MATHS", label: "math", image: "/math.png" },
  { category: "STRATEGY", label: "classical", image: "/classic.png" },
  { category: "PUZZLE", label: "puzzle", image: "/puzzle.png" },
  { category: "MEMORY", label: "memory", image: "/memory.png" },
];

export const DEFAULT_RATING = 1000;

/** Best rating the user has in a category (default for unplayed ones). */
export const categoryRating = (ratings: Rating[], category: GameCategory) =>
  Math.max(DEFAULT_RATING, ...ratings.filter((r) => r.category === category).map((r) => r.rating));

/** Rating shown next to the username: the sprint duel one. */
export const headerRating = (ratings: Rating[]) =>
  ratings.find((r) => r.mode === "SPRINT_DUEL")?.rating ?? DEFAULT_RATING;
