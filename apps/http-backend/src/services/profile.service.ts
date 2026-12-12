import type { GameModeName, GameOutcome } from "@repo/db";
import { CacheManager, cacheKeys, cacheTtl } from "@repo/redis";
import { encodeHistoryCursor, GAME_HISTORY_DEFAULT_LIMIT, type GameHistoryCursor, type GameHistoryQuery } from "@repo/validators";
import { HttpError } from "../lib/http-error.ts";
import { followRepo } from "../repos/follow.repo.ts";
import { gameRepo } from "../repos/game.repo.ts";
import { ratingRepo } from "../repos/rating.repo.ts";
import { userRepo } from "../repos/user.repo.ts";

const cache = CacheManager.getInstance();

// Cached values go through JSON, so dates are kept as ISO strings.

async function loadDetails(userId: string) {
  const [user, friendsCount, ratings] = await Promise.all([
    userRepo.findPublicById(userId),
    followRepo.countFriends(userId),
    ratingRepo.findByUser(userId),
  ]);
  if (!user) return null;

  return {
    id: user.id,
    username: user.username,
    joinedAt: user.createdAt.toISOString(),
    friendsCount,
    ratings: ratings.map((r) => ({
      mode: r.gameMode.name,
      category: r.gameMode.category,
      rating: r.rating,
      gamesPlayed: r.gamesPlayed,
    })),
  };
}

/** One game in a user's history, from their side. */
export type HistoryItem = {
  gameId: string;
  mode: GameModeName;
  opponent: { username: string } | null;
  myScore: number;
  opponentScore: number;
  outcome: GameOutcome;
  ratingDelta: number;
  endedAt: string;
};

export type HistoryPage = { items: HistoryItem[]; nextCursor: string | null };

/** Keyset page of a user's history: fetch one extra row to know whether another page exists. */
async function historyPage(userId: string, after: GameHistoryCursor | undefined, limit: number): Promise<HistoryPage> {
  const rows = await gameRepo.findHistoryPage(userId, after, limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((r) => ({
      gameId: r.gameId,
      mode: r.mode,
      opponent: r.opponentUsername === null ? null : { username: r.opponentUsername },
      myScore: r.correct,
      opponentScore: r.opponentCorrect ?? 0,
      outcome: r.outcome,
      ratingDelta: r.ratingAfter - r.ratingBefore,
      endedAt: new Date(r.endedAt).toISOString(),
    })),
    nextCursor: rows.length > limit && last ? encodeHistoryCursor({ endedAt: new Date(last.endedAt), gameId: last.gameId }) : null,
  };
}

/** Not cached: changes after every game. */
async function loadGames(userId: string) {
  const [outcomes, first] = await Promise.all([
    gameRepo.countOutcomes(userId),
    historyPage(userId, undefined, GAME_HISTORY_DEFAULT_LIMIT),
  ]);

  const count = (o: GameOutcome) => outcomes.find((x) => x.outcome === o)?._count._all ?? 0;
  const stats = { wins: count("WIN"), losses: count("LOSS"), draws: count("DRAW") };

  // Record against each opponent in the first page of games (usernames are unique).
  type Record = { username: string; played: number; wins: number; losses: number; draws: number };
  const headToHead = new Map<string, Record>();
  for (const g of first.items) {
    if (!g.opponent) continue;
    const row = headToHead.get(g.opponent.username) ?? { username: g.opponent.username, played: 0, wins: 0, losses: 0, draws: 0 };
    row.played++;
    if (g.outcome === "WIN") row.wins++;
    else if (g.outcome === "LOSS") row.losses++;
    else row.draws++;
    headToHead.set(g.opponent.username, row);
  }

  return {
    stats: { played: stats.wins + stats.losses + stats.draws, ...stats },
    // The first page of GET /profile/:username/games; continue from gamesNextCursor.
    recentGames: first.items,
    gamesNextCursor: first.nextCursor,
    headToHead: [...headToHead.values()].sort((a, b) => b.played - a.played),
  };
}

export const profileService = {
  /** Token is valid and the user still exists. */
  async whoami(userId: string) {
    const user = await cache.remember(cacheKeys.user(userId), cacheTtl.user, async () => {
      const u = await userRepo.findPublicById(userId);
      return u && { ...u, createdAt: u.createdAt.toISOString() };
    });
    if (!user) throw new HttpError(403, "user not found");
    return user;
  },

  /** Profile of `username` as seen by `viewerId` (the token's user). */
  async getProfile(viewerId: string, username: string) {
    const userId = (await userRepo.findIdByUsername(username))?.id;
    if (!userId) throw new HttpError(404, "user not found");

    const details = await cache.remember(cacheKeys.profile(userId), cacheTtl.profile, () => loadDetails(userId));
    if (!details) throw new HttpError(404, "user not found");

    const [games, follow] = await Promise.all([
      loadGames(userId),
      viewerId === userId ? null : followRepo.findBetween(viewerId, userId),
    ]);

    return {
      ...details,
      isMe: viewerId === userId,
      // Friend request between the viewer and this user, if any.
      friendship: follow && { status: follow.status, sentByMe: follow.senderId === viewerId },
      ...games,
    };
  },

  /** GET /profile/:username/games: a keyset page of the user's history, newest first. */
  async getGames(username: string, { cursor, limit }: GameHistoryQuery): Promise<HistoryPage> {
    const userId = (await userRepo.findIdByUsername(username))?.id;
    if (!userId) throw new HttpError(404, "user not found");
    return historyPage(userId, cursor, limit);
  },
};
