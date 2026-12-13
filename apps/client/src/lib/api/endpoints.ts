import { api } from "./client";
import type { AuthUser, GameDetails, HistoryPage } from "./types";

// Cached reads (profiles, friends, game modes, results) and friendship changes live in
// src/store/api.ts. These are the calls that are deliberately not cached.

type Credentials = { email: string; password: string };

export const authApi = {
  register: (body: Credentials) => api<null>("/auth/register", { method: "POST", body, auth: false }),
  login: (body: Credentials) => api<{ token: string }>("/auth/login", { method: "POST", body, auth: false }),
  whoami: () => api<{ user: AuthUser }>("/profile/whoami").then((d) => d.user),
};

export const profileApi = {
  /** The page after `cursor` (from the profile's gamesNextCursor or the previous page). */
  games: (username: string, cursor: string) =>
    api<HistoryPage>(`/profile/${encodeURIComponent(username)}/games?cursor=${encodeURIComponent(cursor)}`),
};

export const gamesApi = {
  /** Live lookups while a match may be running: always fresh. */
  get: (id: string) => api<{ game: GameDetails }>(`/games/${encodeURIComponent(id)}`).then((d) => d.game),
};
