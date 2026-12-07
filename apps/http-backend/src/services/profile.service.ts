import type { GameOutcome } from "@repo/db";
import { CacheManager, cacheKeys, cacheTtl } from "@repo/redis";
import { HttpError } from "../lib/http-error.ts";
import { followRepo } from "../repos/follow.repo.ts";
import { gameRepo } from "../repos/game.repo.ts";
import { ratingRepo } from "../repos/rating.repo.ts";
import { userRepo } from "../repos/user.repo.ts";

const RECENT_GAMES = 20;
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

/** Not cached: changes after every game. */
async function loadGames(userId: string) {
  const [outcomes, recent] = await Promise.all([
    gameRepo.countOutcomes(userId),
    gameRepo.findRecentForUser(userId, RECENT_GAMES),
  ]);

  const count = (o: GameOutcome) => outcomes.find((x) => x.outcome === o)?._count._all ?? 0;
  const stats = { wins: count("WIN"), losses: count("LOSS"), draws: count("DRAW") };

  const recentGames = recent.map((g) => ({
    gameId: g.game.id,
    mode: g.game.gameMode.name,
    category: g.game.gameMode.category,
    endedAt: g.endedAt.toISOString(),
    me: {
      correct: g.correct,
      wrong: g.wrong,
      ratingBefore: g.ratingBefore,
      ratingAfter: g.ratingAfter,
      outcome: g.outcome,
    },
    opponents: g.game.players.map((p) => ({
      id: p.user.id,
      username: p.user.username,
      correct: p.correct,
      wrong: p.wrong,
      ratingBefore: p.ratingBefore,
      ratingAfter: p.ratingAfter,
      outcome: p.outcome,
    })),
  }));

  // Head-to-head record against everyone in the recent games.
  const h2h = new Map<string, { id: string; username: string; played: number; wins: number; losses: number; draws: number }>();
  for (const game of recentGames) {
    for (const opp of game.opponents) {
      const row = h2h.get(opp.id) ?? { id: opp.id, username: opp.username, played: 0, wins: 0, losses: 0, draws: 0 };
      row.played++;
      if (game.me.outcome === "WIN") row.wins++;
      else if (game.me.outcome === "LOSS") row.losses++;
      else row.draws++;
      h2h.set(opp.id, row);
    }
  }

  return {
    stats: { played: stats.wins + stats.losses + stats.draws, ...stats },
    recentGames,
    opponents: [...h2h.values()].sort((a, b) => b.played - a.played),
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

  async getProfile(viewerId: string, target: { userId?: string; username?: string }) {
    let userId = target.userId;
    if (!userId && target.username) {
      userId = (await userRepo.findIdByUsername(target.username))?.id;
    }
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
};
