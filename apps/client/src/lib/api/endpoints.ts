import { api } from "./client";
import type { AuthUser, FollowStatus, FriendsList, GameDetails, GameMode, HistoryPage, Profile, SearchUser } from "./types";

type Credentials = { email: string; password: string };

export const authApi = {
  register: (body: Credentials) => api<null>("/auth/register", { method: "POST", body, auth: false }),
  login: (body: Credentials) => api<{ token: string }>("/auth/login", { method: "POST", body, auth: false }),
  whoami: () => api<{ user: AuthUser }>("/profile/whoami").then((d) => d.user),
};

export const profileApi = {
  get: (username: string) =>
    api<{ profile: Profile }>(`/profile/${encodeURIComponent(username)}`).then((d) => d.profile),
  /** The page after `cursor` (from the profile's gamesNextCursor or the previous page). */
  games: (username: string, cursor: string) =>
    api<HistoryPage>(`/profile/${encodeURIComponent(username)}/games?cursor=${encodeURIComponent(cursor)}`),
};

export const friendsApi = {
  list: () => api<FriendsList>("/friends"),
  search: (q: string) =>
    api<{ users: SearchUser[] }>(`/friends/search?q=${encodeURIComponent(q)}`).then((d) => d.users),
  sendRequest: (sendTo: string) => api<{ sendTo: string }>("/friends/requests", { method: "POST", body: { sendTo } }),
  respond: (sentBy: string, status: Exclude<FollowStatus, "PENDING">) =>
    api<null>("/friends/requests", { method: "PATCH", body: { sentBy, status } }),
};

export const gamesApi = {
  get: (id: string) => api<{ game: GameDetails }>(`/games/${encodeURIComponent(id)}`).then((d) => d.game),
};

export const metaApi = {
  gameModes: () => api<{ gameModes: GameMode[] }>("/game-modes", { auth: false }).then((d) => d.gameModes),
};
