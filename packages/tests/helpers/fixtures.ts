import { prisma } from "@repo/db";
import type { TestServer } from "./server.ts";

/** Every user a test run creates gets an email on this domain, so cleanup is one query. */
export const TEST_DOMAIN = `test-${Date.now().toString(36)}.local`;
export const PASSWORD = "password123";

let counter = 0;
/** Unique, short local part: becomes the username. */
export const uniqueEmail = (prefix = "u") => `${prefix}${Date.now().toString(36).slice(-4)}${++counter}@${TEST_DOMAIN}`;

export type TestUser = { id: string; email: string; username: string; token: string };

/** Registers + logs in through the API. */
export async function createUser(api: TestServer, prefix?: string): Promise<TestUser> {
  const email = uniqueEmail(prefix);
  const reg = await api.post("/api/v1/auth/register", { email, password: PASSWORD });
  if (reg.status !== 201) throw new Error(`register failed: ${JSON.stringify(reg.body)}`);
  const login = await api.post("/api/v1/auth/login", { email, password: PASSWORD });
  const token = login.body.data.token as string;
  const me = await api.get("/api/v1/profile/whoami", token);
  return { ...me.body.data.user, token };
}

const createdGames: string[] = [];

/** Inserts a finished 1v1 game straight into the DB. */
export async function createFinishedGame(opts: {
  winner: { id: string; correct: number; wrong: number };
  loser: { id: string; correct: number; wrong: number };
  draw?: boolean;
  /** default: now */
  endedAt?: Date;
}) {
  const mode = await prisma.gameMode.findUniqueOrThrow({ where: { name: "SPRINT_DUEL" } });
  const endedAt = opts.endedAt ?? new Date();
  const game = await prisma.game.create({
    data: {
      gameModeId: mode.id,
      seed: "test",
      status: "FINISHED",
      endedAt,
      winnerId: opts.draw ? null : opts.winner.id,
      players: {
        create: [
          { userId: opts.winner.id, correct: opts.winner.correct, wrong: opts.winner.wrong, ratingBefore: 1000, ratingAfter: 1016, outcome: opts.draw ? "DRAW" : "WIN", endedAt },
          { userId: opts.loser.id, correct: opts.loser.correct, wrong: opts.loser.wrong, ratingBefore: 1000, ratingAfter: 984, outcome: opts.draw ? "DRAW" : "LOSS", endedAt },
        ],
      },
    },
  });
  createdGames.push(game.id);
  return game;
}

/** Removes everything this run created (users cascade to follows/ratings/game players). */
export async function cleanupTestData() {
  await prisma.game.deleteMany({ where: { id: { in: createdGames } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: TEST_DOMAIN } } });
}
