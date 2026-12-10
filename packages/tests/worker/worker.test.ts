import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "@repo/db";
import { cacheKeys, RedisManager, rtKeys } from "@repo/redis";
import type { PersistGameJob } from "@repo/validators";
import { Queue, QueueEvents } from "bullmq";
import { eloUpdate, expectedScore } from "worker/elo";
import { InvalidGameError, persistGame } from "worker/persist-game";
import { createPersistWorker } from "worker/worker";
import { cleanupTestData, createUser, type TestUser } from "../helpers/fixtures.ts";
import { startServer, type TestServer } from "../helpers/server.ts";

describe("elo", () => {
  test("equal ratings move ±16, a draw moves nothing", () => {
    expect(eloUpdate(1000, 1000, "WIN")).toEqual([1016, 984]);
    expect(eloUpdate(1000, 1000, "LOSS")).toEqual([984, 1016]);
    expect(eloUpdate(1000, 1000, "DRAW")).toEqual([1000, 1000]);
  });

  test("an upset moves more than an expected win; always zero-sum", () => {
    const [underdog] = eloUpdate(1000, 1400, "WIN");
    const [favourite] = eloUpdate(1400, 1000, "WIN");
    expect(underdog - 1000).toBeGreaterThan(favourite - 1400);
    for (const [a, b, o] of [[1200, 950, "DRAW"], [1500, 1100, "LOSS"], [800, 2000, "WIN"]] as const) {
      const [na, nb] = eloUpdate(a, b, o);
      expect(na + nb).toBe(a + b);
    }
    expect(expectedScore(1000, 1000)).toBe(0.5);
  });
});

const redis = RedisManager.getInstance().client;
let api: TestServer;
let alice: TestUser;
let bob: TestUser;
const gids: string[] = [];

beforeAll(async () => {
  api = await startServer();
  [alice, bob] = await Promise.all([createUser(api, "wka"), createUser(api, "wkb")]);
});

afterAll(async () => {
  await prisma.game.deleteMany({ where: { id: { in: gids } } });
  await cleanupTestData();
  await redis.del(...[alice, bob].map((u) => rtKeys.userState(u.id)));
  await api.stop();
});

function job(winner: TestUser | null, over: Partial<PersistGameJob> = {}): PersistGameJob {
  const gid = crypto.randomUUID();
  gids.push(gid);
  const now = Date.now();
  const player = (u: TestUser, correct: number) => ({
    uid: u.id,
    username: u.username,
    ratingBefore: 1000,
    outcome: (winner === null ? "DRAW" : winner === u ? "WIN" : "LOSS") as "WIN" | "LOSS" | "DRAW",
    correct,
    wrong: 1,
    totalAttempts: correct + 1,
    sumAnswerMs: correct * 900,
    fastestAnswerMs: correct ? 500 : null,
    averageAnswerMs: correct ? 900 : null,
  });
  return {
    gid,
    seed: 12345,
    mode: "SPRINT_DUEL",
    startedAt: now - 60_000,
    endedAt: now,
    durationMs: 60_000,
    winnerId: winner?.id ?? null,
    players: [player(alice, winner === bob ? 3 : 7), player(bob, winner === bob ? 7 : 3)],
    ...over,
  };
}

const rating = async (u: TestUser) =>
  prisma.userRating.findFirst({ where: { userId: u.id, gameMode: { name: "SPRINT_DUEL" } } });

describe("persistGame", () => {
  test("saves the game, both players and new ratings; a retry saves nothing", async () => {
    const j = job(alice);
    const result = await persistGame(j);
    expect(result.saved).toBe(true);
    expect(result.ratings).toEqual([
      { uid: alice.id, before: 1000, after: 1016 },
      { uid: bob.id, before: 1000, after: 984 },
    ]);

    const game = await prisma.game.findUniqueOrThrow({ where: { id: j.gid }, include: { players: true } });
    expect(game).toMatchObject({ status: "FINISHED", winnerId: alice.id, seed: "12345" });
    const a = game.players.find((p) => p.userId === alice.id)!;
    expect(a).toMatchObject({ correct: 7, wrong: 1, ratingBefore: 1000, ratingAfter: 1016, outcome: "WIN" });
    expect(await rating(alice)).toMatchObject({ rating: 1016, gamesPlayed: 1 });
    expect(await rating(bob)).toMatchObject({ rating: 984, gamesPlayed: 1 });

    expect(await persistGame(j)).toEqual({ saved: false, ratings: [] });
    expect(await rating(alice)).toMatchObject({ rating: 1016, gamesPlayed: 1 });
  });

  test("starts from the stored rating and handles a draw", async () => {
    const result = await persistGame(job(null));
    expect(result.ratings.map((r) => r.before)).toEqual([1016, 984]);
    const [a, b] = result.ratings;
    expect(a!.after).toBeLessThan(1016); // the favourite drew: loses a little
    expect(a!.after + b!.after).toBe(2000);
    expect((await rating(alice))!.gamesPlayed).toBe(2);
  });

  test("a deleted player makes the job invalid, not retryable", async () => {
    const j = job(alice);
    j.players[1]!.uid = crypto.randomUUID();
    expect(persistGame(j)).rejects.toBeInstanceOf(InvalidGameError);
    expect(await prisma.game.findUnique({ where: { id: j.gid } })).toBeNull();
  });
});

describe("persist-game worker", () => {
  const queueName = `test-persist-${Date.now().toString(36)}`;
  const connection = () => RedisManager.getInstance().createConnection({ maxRetriesPerRequest: null });
  const queue = new Queue<PersistGameJob>(queueName, { connection: connection() });
  const events = new QueueEvents(queueName, { connection: connection() });
  const worker = createPersistWorker({ queueName });

  beforeAll(async () => {
    await Promise.all([worker.waitUntilReady(), events.waitUntilReady()]);
  });

  afterAll(async () => {
    await worker.close();
    await queue.obliterate({ force: true });
    await Promise.all([queue.close(), events.close()]);
  });

  test("saves the game, clears both players' state and their cached profiles", async () => {
    const j = job(bob);
    for (const u of [alice, bob]) {
      await redis.set(rtKeys.userState(u.id), `playing:${j.gid}`, "EX", 120);
      await redis.set(cacheKeys.profile(u.id), "{}", "EX", 300);
    }
    const added = await queue.add("persist-game", j, { jobId: j.gid });
    const result = await added.waitUntilFinished(events, 10_000);

    expect(result.saved).toBe(true);
    expect(await prisma.game.findUnique({ where: { id: j.gid } })).not.toBeNull();
    for (const u of [alice, bob]) {
      expect(await redis.exists(rtKeys.userState(u.id))).toBe(0);
      expect(await redis.exists(cacheKeys.profile(u.id))).toBe(0);
    }
  });

  test("doesn't clear a state that belongs to a newer game", async () => {
    const j = job(alice);
    await redis.set(rtKeys.userState(alice.id), "searching", "EX", 120);
    const added = await queue.add("persist-game", j, { jobId: j.gid });
    await added.waitUntilFinished(events, 10_000);
    expect(await redis.get(rtKeys.userState(alice.id))).toBe("searching");
    await redis.del(rtKeys.userState(alice.id));
  });

  test("an invalid game fails for good but still frees the players", async () => {
    const j = job(alice);
    const ghost = crypto.randomUUID();
    j.players[1]!.uid = ghost;
    await redis.set(rtKeys.userState(alice.id), `playing:${j.gid}`, "EX", 120);
    await queue.add("persist-game", j, { jobId: j.gid, attempts: 5 });
    // (polled: waitUntilFinished can miss the failure of an UnrecoverableError job)
    for (let i = 0; i < 100 && (await (await queue.getJob(j.gid))?.getState()) !== "failed"; i++) await Bun.sleep(50);

    const failed = (await queue.getJob(j.gid))!;
    expect(await failed.getState()).toBe("failed");
    expect(failed.failedReason).toContain("no longer exists");
    expect(failed.attemptsMade).toBe(1); // not retried
    for (let i = 0; i < 50 && (await redis.exists(rtKeys.userState(alice.id))); i++) await Bun.sleep(20);
    expect(await redis.exists(rtKeys.userState(alice.id))).toBe(0);
  });
});
