import { Prisma, prisma as defaultPrisma, type PrismaClient } from "@repo/db";
import { cacheKeys, CacheManager, RedisManager, rtKeys, rtScripts } from "@repo/redis";
import type { PersistGameJob } from "@repo/validators";
import type { Redis } from "ioredis";
import { DEFAULT_RATING, eloUpdate, type EloOutcome } from "./elo.ts";

/** The job can never succeed (bad shape, deleted user…): don't retry it. */
export class InvalidGameError extends Error {}

export type PersistResult = {
  /** false when the game was already in Postgres (a retry or duplicate) */
  saved: boolean;
  ratings: { uid: string; before: number; after: number }[];
};

const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/**
 * Writes a finished game and both players' new ratings in one transaction.
 * Idempotent on the game id: a second run saves nothing.
 * Ratings start from Postgres (the source of truth), not the job's matchmaking rating.
 */
export async function persistGame(job: PersistGameJob, db: PrismaClient = defaultPrisma): Promise<PersistResult> {
  if (job.players.length !== 2) throw new InvalidGameError(`expected 2 players, got ${job.players.length}`);
  const [a, b] = job.players as [PersistGameJob["players"][0], PersistGameJob["players"][0]];
  if (a.uid === b.uid) throw new InvalidGameError("a player can't play themselves");

  try {
    return await db.$transaction(async (tx) => {
      if (await tx.game.findUnique({ where: { id: job.gid }, select: { id: true } })) {
        return { saved: false, ratings: [] };
      }
      const uids = [a.uid, b.uid];
      if ((await tx.user.count({ where: { id: { in: uids } } })) !== 2) {
        throw new InvalidGameError(`game ${job.gid}: a player no longer exists`);
      }
      const mode = await tx.gameMode.findUniqueOrThrow({ where: { name: job.mode }, select: { id: true } });
      const rows = await tx.userRating.findMany({
        where: { gameModeId: mode.id, userId: { in: uids } },
        select: { userId: true, rating: true },
      });
      const current = (p: typeof a) => rows.find((r) => r.userId === p.uid)?.rating ?? p.ratingBefore ?? DEFAULT_RATING;

      const outcomeA: EloOutcome = job.winnerId === null ? "DRAW" : job.winnerId === a.uid ? "WIN" : "LOSS";
      const outcomeB: EloOutcome = outcomeA === "DRAW" ? "DRAW" : outcomeA === "WIN" ? "LOSS" : "WIN";
      const [beforeA, beforeB] = [current(a), current(b)];
      const [afterA, afterB] = eloUpdate(beforeA, beforeB, outcomeA);
      const endedAt = new Date(job.endedAt);

      await tx.game.create({
        data: {
          id: job.gid,
          gameModeId: mode.id,
          seed: String(job.seed),
          status: "FINISHED",
          startedAt: new Date(job.startedAt),
          endedAt,
          winnerId: job.winnerId,
          players: {
            create: [
              { userId: a.uid, correct: a.correct, wrong: a.wrong, ratingBefore: beforeA, ratingAfter: afterA, outcome: outcomeA, endedAt },
              { userId: b.uid, correct: b.correct, wrong: b.wrong, ratingBefore: beforeB, ratingAfter: afterB, outcome: outcomeB, endedAt },
            ],
          },
        },
      });

      for (const [uid, rating] of [[a.uid, afterA], [b.uid, afterB]] as const) {
        await tx.userRating.upsert({
          where: { userId_gameModeId: { userId: uid, gameModeId: mode.id } },
          create: { userId: uid, gameModeId: mode.id, rating, gamesPlayed: 1 },
          update: { rating, gamesPlayed: { increment: 1 } },
        });
      }

      return {
        saved: true,
        ratings: [
          { uid: a.uid, before: beforeA, after: afterA },
          { uid: b.uid, before: beforeB, after: afterB },
        ],
      };
    });
  } catch (err) {
    // Another worker saved the same game between our check and insert.
    if (isUniqueViolation(err)) return { saved: false, ratings: [] };
    throw err;
  }
}

/**
 * Frees both players to search again (only if they are still in this game) and drops
 * their cached profiles, which hold the ratings. Run after the game is saved, or once
 * it never will be.
 */
export async function releasePlayers(
  job: Pick<PersistGameJob, "gid" | "players">,
  redis: Redis = RedisManager.getInstance().client,
): Promise<void> {
  await Promise.all(
    job.players.map((p) => rtScripts.delIfEquals(redis, rtKeys.userState(p.uid), `playing:${job.gid}`)),
  );
  await CacheManager.getInstance().del(...job.players.map((p) => cacheKeys.profile(p.uid)));
}
