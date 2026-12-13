import { createApi, type BaseQueryFn } from "@reduxjs/toolkit/query/react";
import { api, ApiError } from "@/lib/api/client";
import type { FollowStatus, FriendsList, GameDetails, GameMode, Profile, SearchUser } from "@/lib/api/types";

/**
 * How long cached data counts as fresh. A page that mounts with data older than
 * this shows the cached copy straight away and refetches it in the background.
 */
export const REVALIDATE_AFTER_S = 60;
/** How long data nobody is looking at stays in the cache. */
const KEEP_UNUSED_S = 5 * 60;

/** Errors as components see them: the HTTP status (0 = network) and the server's message. */
export type QueryError = { status: number; message: string };

type Args = { path: string; method?: string; body?: unknown; auth?: boolean };

/** Runs requests through the existing `api()` client (token, 401 handling, response unwrapping). */
const baseQuery: BaseQueryFn<Args, unknown, QueryError> = async ({ path, ...options }) => {
  try {
    return { data: await api<unknown>(path, options) };
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(0, String(e));
    return { error: { status: err.status, message: err.message } };
  }
};

export const apiSlice = createApi({
  reducerPath: "api",
  baseQuery,
  tagTypes: ["Profile", "Friends", "Game"],
  keepUnusedDataFor: KEEP_UNUSED_S,
  refetchOnMountOrArgChange: REVALIDATE_AFTER_S,
  endpoints: (build) => ({
    getProfile: build.query<Profile, string>({
      query: (username) => ({ path: `/profile/${encodeURIComponent(username)}` }),
      transformResponse: (d: { profile: Profile }) => d.profile,
      providesTags: (_r, _e, username) => [{ type: "Profile", id: username }],
    }),

    getFriends: build.query<FriendsList, void>({
      query: () => ({ path: "/friends" }),
      providesTags: ["Friends"],
    }),

    searchUsers: build.query<SearchUser[], string>({
      query: (q) => ({ path: `/friends/search?q=${encodeURIComponent(q)}` }),
      transformResponse: (d: { users: SearchUser[] }) => d.users,
      keepUnusedDataFor: 30,
    }),

    getGame: build.query<GameDetails, string>({
      query: (id) => ({ path: `/games/${encodeURIComponent(id)}` }),
      transformResponse: (d: { game: GameDetails }) => d.game,
      providesTags: (_r, _e, id) => [{ type: "Game", id }],
    }),

    // Static config: fetched once per session.
    getGameModes: build.query<GameMode[], void>({
      query: () => ({ path: "/game-modes", auth: false }),
      transformResponse: (d: { gameModes: GameMode[] }) => d.gameModes,
      keepUnusedDataFor: 60 * 60,
    }),

    // Friendship changes touch friend lists, friend counts and the button on profiles.
    sendFriendRequest: build.mutation<unknown, string>({
      query: (sendTo) => ({ path: "/friends/requests", method: "POST", body: { sendTo } }),
      invalidatesTags: ["Profile", "Friends"],
    }),
    respondFriendRequest: build.mutation<unknown, { sentBy: string; status: Exclude<FollowStatus, "PENDING"> }>({
      query: (body) => ({ path: "/friends/requests", method: "PATCH", body }),
      invalidatesTags: ["Profile", "Friends"],
    }),
  }),
});

export const {
  useGetProfileQuery,
  useGetFriendsQuery,
  useSearchUsersQuery,
  useGetGameQuery,
  useGetGameModesQuery,
  useSendFriendRequestMutation,
  useRespondFriendRequestMutation,
} = apiSlice;
