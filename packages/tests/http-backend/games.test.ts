import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { RedisManager, rtKeys } from "@repo/redis";
import { cleanupTestData, createFinishedGame, createUser, type TestUser } from "../helpers/fixtures.ts";
import { startServer, type TestServer } from "../helpers/server.ts";

const redis = RedisManager.getInstance().client;
let api: TestServer;
let alice: TestUser;
let bob: TestUser;
const snapshots: string[] = [];

beforeAll(async () => {
  api = await startServer();
  [alice, bob] = await Promise.all([createUser(api, "gma"), createUser(api, "gmb")]);
});

afterAll(async () => {
  if (snapshots.length) await redis.del(...snapshots.map(rtKeys.room));
  await cleanupTestData();
  await api.stop();
});

/** Writes a game-server style `room:{gid}` snapshot. */
async function snapshot(opts: { endAt: number; a: [number, number]; b: [number, number]; status?: "LIVE" | "ENDED" }) {
  const gid = crypto.randomUUID();
  snapshots.push(gid);
  const player = (u: TestUser, [correct, wrong]: [number, number]) => ({
    userId: u.id,
    qIndex: correct,
    correct,
    wrong,
    sumAnswerMs: correct * 1000,
    connected: true,
  });
  await redis.set(
    rtKeys.room(gid),
    JSON.stringify({
      id: gid,
      seed: 987654321,
      endAt: opts.endAt,
      status: opts.status ?? "LIVE",
      players: { [alice.id]: player(alice, opts.a), [bob.id]: player(bob, opts.b) },
      meta: {
        durationMs: 60_000,
        startedAt: opts.endAt - 60_000,
        players: { [alice.id]: { rating: 1010, username: alice.username }, [bob.id]: { rating: 990, username: bob.username } },
      },
      owner: "gs-test",
    }),
    "EX",
    60,
  );
  return gid;
}

describe("GET /games/:id", () => {
  test("needs a token, a uuid, and an existing game", async () => {
    expect((await api.get(`/api/v1/games/${crypto.randomUUID()}`)).status).toBe(401);
    expect((await api.get("/api/v1/games/not-a-uuid", alice.token)).status).toBe(400);
    const missing = await api.get(`/api/v1/games/${crypto.randomUUID()}`, alice.token);
    expect(missing.status).toBe(404);
    expect(missing.body.message).toBe("game not found");
  });

  test("a saved game: FINISHED, best player first, with rating changes", async () => {
    const game = await createFinishedGame({
      winner: { id: bob.id, correct: 9, wrong: 1 },
      loser: { id: alice.id, correct: 4, wrong: 2 },
    });
    const res = await api.get(`/api/v1/games/${game.id}`, alice.token);
    expect(res.status).toBe(200);
    const g = res.body.data.game;
    expect(g).toMatchObject({ id: game.id, mode: "SPRINT_DUEL", category: "MATHS", status: "FINISHED", winnerId: bob.id });
    expect(g.players).toEqual([
      { id: bob.id, username: bob.username, correct: 9, wrong: 1, ratingBefore: 1000, ratingAfter: 1016, outcome: "WIN" },
      { id: alice.id, username: alice.username, correct: 4, wrong: 2, ratingBefore: 1000, ratingAfter: 984, outcome: "LOSS" },
    ]);
    expect(JSON.stringify(g)).not.toContain('"seed"');
  });

  test("a live game (snapshot only): LIVE, no outcome, no rating change", async () => {
    const gid = await snapshot({ endAt: Date.now() + 30_000, a: [5, 0], b: [3, 1] });
    const g = (await api.get(`/api/v1/games/${gid}`, bob.token)).body.data.game;
    expect(g).toMatchObject({ id: gid, status: "LIVE", winnerId: null, endedAt: null, durationS: 60 });
    expect(g.players[0]).toEqual({
      id: alice.id,
      username: alice.username,
      correct: 5,
      wrong: 0,
      ratingBefore: 1010,
      ratingAfter: null,
      outcome: null,
    });
    expect(JSON.stringify(g)).not.toContain("987654321"); // no seed
  });

  test("ended but not saved yet: ENDED with the winner; ties on correct+wrong are a draw", async () => {
    const won = await snapshot({ endAt: Date.now() - 1_000, a: [2, 0], b: [6, 3], status: "ENDED" });
    const g = (await api.get(`/api/v1/games/${won}`, alice.token)).body.data.game;
    expect(g).toMatchObject({ status: "ENDED", winnerId: bob.id });
    expect(g.players.map((p: any) => p.outcome)).toEqual(["WIN", "LOSS"]);

    // Time is up even though the snapshot still says LIVE (the ticker hadn't run yet).
    const draw = await snapshot({ endAt: Date.now() - 1_000, a: [4, 1], b: [4, 1] });
    const d = (await api.get(`/api/v1/games/${draw}`, alice.token)).body.data.game;
    expect(d).toMatchObject({ status: "ENDED", winnerId: null });
    expect(d.players.map((p: any) => p.outcome)).toEqual(["DRAW", "DRAW"]);
  });
});
