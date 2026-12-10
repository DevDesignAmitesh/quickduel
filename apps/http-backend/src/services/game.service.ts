import { prisma, type GameCategory, type GameModeName, type GameOutcome } from "@repo/db";
import { RedisManager, rtKeys } from "@repo/redis";
import { HttpError } from "../lib/http-error.ts";
import { gameRepo } from "../repos/game.repo.ts";

/**
 * LIVE:     still being played (from the game server's snapshot)
 * ENDED:    time is up, results known, not saved yet (ratings not updated yet)
 * FINISHED: saved by the worker, with rating changes
 */
export type GameDetailsStatus = "LIVE" | "ENDED" | "FINISHED";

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
  status: GameDetailsStatus;
  startedAt: string;
  /** when it ended, or (LIVE) when it will */
  endedAt: string | null;
  endAt: string | null;
  /** null on a draw or while LIVE */
  winnerId: string | null;
  /** best first */
  players: GameDetailsPlayer[];
};

/** What the game server writes to `room:{gid}` (game-core Room + meta). */
type RoomSnapshot = {
  id: string;
  endAt: number;
  status: "LIVE" | "ENDED";
  players: Record<string, { userId: string; correct: number; wrong: number; sumAnswerMs: number }>;
  meta?: {
    players: Record<string, { rating: number; username: string | null }>;
    durationMs: number;
    startedAt: number;
  };
};

/** Same order as game-core: more correct, then fewer wrong, then less time. */
const compare = (a: RoomSnapshot["players"][string], b: RoomSnapshot["players"][string]) =>
  b.correct - a.correct || a.wrong - b.wrong || a.sumAnswerMs - b.sumAnswerMs;

async function fromSnapshot(id: string): Promise<GameDetails | null> {
  let raw: string | null;
  try {
    raw = await RedisManager.getInstance().client.get(rtKeys.room(id));
  } catch {
    return null; // redis down: behave as "not found" rather than 500
  }
  if (!raw) return null;
  const room = JSON.parse(raw) as RoomSnapshot;
  const meta = room.meta;
  const ranking = Object.values(room.players).sort(compare);
  const ended = room.status === "ENDED" || Date.now() >= room.endAt;

  const [first, second] = ranking;
  const draw = !first || (second && first.correct === second.correct && first.wrong === second.wrong);
  const winnerId = ended && !draw ? first!.userId : null;

  const [users, mode] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ranking.map((p) => p.userId) } }, select: { id: true, username: true } }),
    prisma.gameMode.findUnique({ where: { name: "SPRINT_DUEL" }, select: { name: true, category: true, durationS: true } }),
  ]);
  const username = (uid: string) =>
    users.find((u) => u.id === uid)?.username ?? meta?.players[uid]?.username ?? "unknown";

  return {
    id,
    mode: mode?.name ?? "SPRINT_DUEL",
    category: mode?.category ?? "MATHS",
    durationS: meta ? Math.round(meta.durationMs / 1000) : (mode?.durationS ?? 60),
    status: ended ? "ENDED" : "LIVE",
    startedAt: new Date(meta?.startedAt ?? room.endAt - (meta?.durationMs ?? 60_000)).toISOString(),
    endedAt: ended ? new Date(room.endAt).toISOString() : null,
    endAt: new Date(room.endAt).toISOString(),
    winnerId,
    players: ranking.map((p) => ({
      id: p.userId,
      username: username(p.userId),
      correct: p.correct,
      wrong: p.wrong,
      ratingBefore: meta?.players[p.userId]?.rating ?? 1000,
      ratingAfter: null,
      outcome: !ended ? null : winnerId === null ? "DRAW" : winnerId === p.userId ? "WIN" : "LOSS",
    })),
  };
}

export const gameService = {
  /** A saved game from Postgres; else the live / just-ended one from the game server's snapshot. */
  async get(id: string): Promise<GameDetails> {
    const game = await gameRepo.findById(id);
    if (game) {
      return {
        id: game.id,
        mode: game.gameMode.name,
        category: game.gameMode.category,
        durationS: game.gameMode.durationS,
        status: "FINISHED",
        startedAt: game.startedAt.toISOString(),
        endedAt: game.endedAt?.toISOString() ?? null,
        endAt: game.endedAt?.toISOString() ?? null,
        winnerId: game.winnerId,
        players: game.players.map((p) => ({
          id: p.user.id,
          username: p.user.username,
          correct: p.correct,
          wrong: p.wrong,
          ratingBefore: p.ratingBefore,
          ratingAfter: p.ratingAfter,
          outcome: p.outcome,
        })),
      };
    }
    const live = await fromSnapshot(id);
    if (!live) throw new HttpError(404, "game not found");
    return live;
  },
};
