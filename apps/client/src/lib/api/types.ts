// Shapes returned by http-backend (`data` of `{ success, message, data }`).

export type GameCategory = "MATHS" | "STRATEGY" | "MEMORY" | "PUZZLE";
export type GameModeName = "SPRINT_DUEL" | "FASTEST_FINGERS_DUELS" | "MIND_SNAP_DUELS";
export type GameOutcome = "WIN" | "LOSS" | "DRAW";
export type FollowStatus = "PENDING" | "ACCEPTED" | "REJECTED";

export type AuthUser = {
  id: string;
  username: string;
  email: string;
  createdAt: string;
};

export type SearchUser = { id: string; username: string };

/** GET /friends */
export type FriendsList = {
  friends: (SearchUser & { since: string })[];
  incoming: (SearchUser & { sentAt: string })[];
};

export type GameMode = {
  id: string;
  name: GameModeName;
  category: GameCategory;
  players: number;
  durationS: number;
};

export type Rating = {
  mode: GameModeName;
  category: GameCategory;
  rating: number;
  gamesPlayed: number;
};

type PlayerResult = {
  correct: number;
  wrong: number;
  ratingBefore: number;
  ratingAfter: number;
  outcome: GameOutcome;
};

export type RecentGame = {
  gameId: string;
  mode: GameModeName;
  category: GameCategory;
  endedAt: string;
  me: PlayerResult;
  opponent: (PlayerResult & { id: string; username: string }) | null;
};

export type HeadToHead = {
  id: string;
  username: string;
  played: number;
  wins: number;
  losses: number;
  draws: number;
};

export type Profile = {
  id: string;
  username: string;
  joinedAt: string;
  friendsCount: number;
  ratings: Rating[];
  isMe: boolean;
  friendship: { status: FollowStatus; sentByMe: boolean } | null;
  stats: { played: number; wins: number; losses: number; draws: number };
  recentGames: RecentGame[];
  headToHead: HeadToHead[];
};

/** LIVE: being played · ENDED: over, not saved yet (no rating change) · FINISHED: saved */
export type GameStatus = "LIVE" | "ENDED" | "FINISHED";

export type GameDetailsPlayer = {
  id: string;
  username: string;
  correct: number;
  wrong: number;
  ratingBefore: number;
  ratingAfter: number | null;
  outcome: GameOutcome | null;
};

export type GameDetails = {
  id: string;
  mode: GameModeName;
  category: GameCategory;
  durationS: number;
  status: GameStatus;
  startedAt: string;
  endedAt: string | null;
  endAt: string | null;
  winnerId: string | null;
  /** best first */
  players: GameDetailsPlayer[];
};
