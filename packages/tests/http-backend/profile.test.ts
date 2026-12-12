import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import jwt from "jsonwebtoken";
import { prisma } from "@repo/db";
import { RedisManager, cacheKeys } from "@repo/redis";
import { cleanupTestData, createFinishedGame, createUser, type TestUser } from "../helpers/fixtures.ts";
import { startServer, type TestServer } from "../helpers/server.ts";

let api: TestServer;
beforeAll(async () => (api = await startServer()));
afterAll(async () => {
  await cleanupTestData();
  await api.stop();
});

const profile = (username: string, viewer: TestUser) => api.get(`/api/v1/profile/${username}`, viewer.token);

describe("GET /profile/whoami", () => {
  test("returns the public user and caches it", async () => {
    const u = await createUser(api, "who");
    const res = await api.get("/api/v1/profile/whoami", u.token);
    expect(res.status).toBe(200);
    expect(res.body.data.user).toEqual({ id: u.id, username: u.username, email: u.email, createdAt: expect.any(String) });
    expect(res.body.data.user.passwordHash).toBeUndefined();

    const ttl = await RedisManager.getInstance().client.ttl(cacheKeys.user(u.id));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(300);
  });

  test("valid token for a user that does not exist -> 403", async () => {
    const token = jwt.sign({ userId: crypto.randomUUID() }, process.env.JWT_SECRET!);
    expect((await api.get("/api/v1/profile/whoami", token)).status).toBe(403);
  });
});

describe("GET /profile/:username", () => {
  test("own profile: isMe, no friendship, empty games", async () => {
    const u = await createUser(api, "own");
    const res = await profile(u.username, u);
    expect(res.status).toBe(200);
    expect(res.body.data.profile).toEqual({
      id: u.id,
      username: u.username,
      joinedAt: expect.any(String),
      friendsCount: 0,
      ratings: [],
      isMe: true,
      friendship: null,
      stats: { played: 0, wins: 0, losses: 0, draws: 0 },
      recentGames: [],
      gamesNextCursor: null,
      headToHead: [],
    });
  });

  test("never exposes the email", async () => {
    const a = await createUser(api, "pe");
    const b = await createUser(api, "pf");
    const res = await profile(b.username, a);
    expect(JSON.stringify(res.body)).not.toContain(b.email);
  });

  test("unknown username -> 404", async () => {
    const u = await createUser(api, "unk");
    expect(await profile("no_such_user_zzz", u)).toEqual({ status: 404, body: { success: false, message: "user not found" } });
  });

  test("the old GET /profile route is gone", async () => {
    const u = await createUser(api, "old");
    expect((await api.get("/api/v1/profile", u.token)).status).toBe(404);
  });

  test("friendship from the viewer's side, and friendsCount refreshes after accept", async () => {
    const a = await createUser(api, "fra");
    const b = await createUser(api, "frb");

    // Warm b's cached details while friendsCount is 0.
    expect((await profile(b.username, b)).body.data.profile.friendsCount).toBe(0);

    await api.post("/api/v1/friends/requests", { sendTo: b.id }, a.token);
    expect((await profile(b.username, a)).body.data.profile.friendship).toEqual({ status: "PENDING", sentByMe: true });
    expect((await profile(a.username, b)).body.data.profile.friendship).toEqual({ status: "PENDING", sentByMe: false });

    await api.patch("/api/v1/friends/requests", { sentBy: a.id, status: "ACCEPTED" }, b.token);
    const after = (await profile(b.username, a)).body.data.profile;
    expect(after.friendsCount).toBe(1); // cache was invalidated
    expect(after.friendship).toEqual({ status: "ACCEPTED", sentByMe: true });
  });

  test("1v1 games: single opponent, stats, head-to-head", async () => {
    const me = await createUser(api, "gme");
    const opp = await createUser(api, "gop");
    await createFinishedGame({ winner: { id: me.id, correct: 12, wrong: 2 }, loser: { id: opp.id, correct: 9, wrong: 4 } });
    await createFinishedGame({ winner: { id: opp.id, correct: 10, wrong: 1 }, loser: { id: me.id, correct: 8, wrong: 3 } });
    await createFinishedGame({ winner: { id: me.id, correct: 7, wrong: 0 }, loser: { id: opp.id, correct: 7, wrong: 0 }, draw: true });

    const p = (await profile(me.username, opp)).body.data.profile;
    expect(p.stats).toEqual({ played: 3, wins: 1, losses: 1, draws: 1 });
    expect(p.recentGames).toHaveLength(3);

    expect(p.gamesNextCursor).toBeNull();
    for (const g of p.recentGames) {
      expect(g.opponent).toEqual({ username: opp.username });
      expect(g.mode).toBe("SPRINT_DUEL");
    }
    // Computed on the server, from my side: scores, outcome, rating change.
    const win = p.recentGames.find((g: any) => g.outcome === "WIN");
    expect(win).toEqual({
      gameId: expect.any(String),
      mode: "SPRINT_DUEL",
      opponent: { username: opp.username },
      myScore: 12,
      opponentScore: 9,
      outcome: "WIN",
      ratingDelta: 16,
      endedAt: expect.any(String),
    });
    expect(p.recentGames.find((g: any) => g.outcome === "LOSS")).toMatchObject({ myScore: 8, opponentScore: 10, ratingDelta: -16 });

    expect(p.headToHead).toEqual([{ username: opp.username, played: 3, wins: 1, losses: 1, draws: 1 }]);
  });

  test("recent games are newest first", async () => {
    const me = await createUser(api, "ord");
    const opp = await createUser(api, "ordo");
    const g1 = await createFinishedGame({ winner: { id: me.id, correct: 1, wrong: 0 }, loser: { id: opp.id, correct: 0, wrong: 0 } });
    await Bun.sleep(5);
    const g2 = await createFinishedGame({ winner: { id: opp.id, correct: 1, wrong: 0 }, loser: { id: me.id, correct: 0, wrong: 0 } });
    const ids = (await profile(me.username, me)).body.data.profile.recentGames.map((g: any) => g.gameId);
    expect(ids).toEqual([g2.id, g1.id]);
  });

  test("ratings come from user_rating with mode and category", async () => {
    const u = await createUser(api, "rat");
    const mode = await prisma.gameMode.findUniqueOrThrow({ where: { name: "SPRINT_DUEL" } });
    await prisma.userRating.create({ data: { userId: u.id, gameModeId: mode.id, rating: 1234, gamesPlayed: 5 } });
    const p = (await profile(u.username, u)).body.data.profile;
    expect(p.ratings).toEqual([{ mode: "SPRINT_DUEL", category: "MATHS", rating: 1234, gamesPlayed: 5 }]);
  });
});
