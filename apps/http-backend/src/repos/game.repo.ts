import { Prisma, prisma, type GameModeName, type GameOutcome } from "@repo/db";

/** One row of a user's game history (their own result + the opponent's score). */
export type HistoryRow = {
  gameId: string;
  endedAt: Date;
  mode: GameModeName;
  correct: number;
  outcome: GameOutcome;
  ratingBefore: number;
  ratingAfter: number;
  opponentUsername: string | null;
  opponentCorrect: number | null;
};

export const gameRepo = {
  /**
   * A page of the user's games, newest first, strictly after `after` (keyset pagination).
   * The row comparison `(ended_at, game_id) < (…, …)` matches the index
   * (user_id, ended_at DESC, game_id DESC), so Postgres seeks straight to the cursor and
   * reads `limit` entries: page 500 costs the same as page 1 (OFFSET would scan and skip).
   */
  findHistoryPage: (userId: string, after: { endedAt: Date; gameId: string } | undefined, limit: number) =>
    prisma.$queryRaw<HistoryRow[]>`
      SELECT gp.game_id AS "gameId", gp.ended_at AS "endedAt", gm.name AS "mode",
             gp.correct, gp.outcome, gp.rating_before AS "ratingBefore", gp.rating_after AS "ratingAfter",
             opp.username AS "opponentUsername", opp.correct AS "opponentCorrect"
      FROM game_player gp
      JOIN game g ON g.id = gp.game_id
      JOIN game_mode gm ON gm.id = g.game_mode_id
      LEFT JOIN LATERAL (
        SELECT u.username, o.correct
        FROM game_player o JOIN "user" u ON u.id = o.user_id
        WHERE o.game_id = gp.game_id AND o.user_id <> gp.user_id
        LIMIT 1
      ) opp ON true
      WHERE gp.user_id = ${userId}::uuid
      ${after ? Prisma.sql`AND (gp.ended_at, gp.game_id) < (${after.endedAt.toISOString()}::timestamp(3), ${after.gameId}::uuid)` : Prisma.empty}
      ORDER BY gp.ended_at DESC, gp.game_id DESC
      LIMIT ${limit}
    `,

  countOutcomes: (userId: string) =>
    prisma.gamePlayer.groupBy({
      by: ["outcome"],
      where: { userId },
      _count: { _all: true },
    }),

  /** A saved (finished) game with both players. */
  findById: (id: string) =>
    prisma.game.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        startedAt: true,
        endedAt: true,
        winnerId: true,
        gameMode: { select: { name: true, category: true, durationS: true } },
        players: {
          orderBy: [{ correct: "desc" }, { wrong: "asc" }],
          select: {
            correct: true,
            wrong: true,
            ratingBefore: true,
            ratingAfter: true,
            outcome: true,
            user: { select: { id: true, username: true } },
          },
        },
      },
    }),
};
