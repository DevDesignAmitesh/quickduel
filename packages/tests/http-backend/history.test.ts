import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { encodeHistoryCursor } from "@repo/validators";
import { cleanupTestData, createFinishedGame, createUser, type TestUser } from "../helpers/fixtures.ts";
import { startServer, type TestServer } from "../helpers/server.ts";

let api: TestServer;
let me: TestUser;
let opp: TestUser;
/** the 45 games, newest first (what the API must return, in this order) */
let expected: string[] = [];

const BASE = Date.UTC(2026, 0, 1, 12, 0, 0);

const games = (username: string, viewer: TestUser, query = "") =>
  api.get(`/api/v1/profile/${username}/games${query}`, viewer.token);

/** Follows nextCursor until it's null; returns every page. */
async function pageAll(username: string, limit: number, between?: (pageNo: number) => Promise<void>) {
  const pages: { items: any[]; nextCursor: string | null }[] = [];
  let cursor: string | null = null;
  do {
    const query: string = `?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await games(username, me, query);
    expect(res.status).toBe(200);
    pages.push(res.body.data);
    cursor = res.body.data.nextCursor;
    await between?.(pages.length);
  } while (cursor);
  return pages;
}

beforeAll(async () => {
  api = await startServer();
  me = await createUser(api, "hist");
  opp = await createUser(api, "histo");
  // 45 games one minute apart, plus 3 that end in the same millisecond (ties broken by gameId).
  const made: { id: string; endedAt: number }[] = [];
  for (let i = 0; i < 42; i++) {
    const endedAt = new Date(BASE + i * 60_000);
    const g = await createFinishedGame({ winner: { id: me.id, correct: i, wrong: 0 }, loser: { id: opp.id, correct: 0, wrong: 1 }, endedAt });
    made.push({ id: g.id, endedAt: endedAt.getTime() });
  }
  const tie = new Date(BASE + 20 * 60_000 + 30_000);
  for (let i = 0; i < 3; i++) {
    const g = await createFinishedGame({ winner: { id: opp.id, correct: 5, wrong: 0 }, loser: { id: me.id, correct: 1, wrong: 0 }, endedAt: tie });
    made.push({ id: g.id, endedAt: tie.getTime() });
  }
  // endedAt desc, then gameId desc (uuids compare as text the same way Postgres orders them)
  expected = made.sort((a, b) => b.endedAt - a.endedAt || (a.id < b.id ? 1 : -1)).map((g) => g.id);
});

afterAll(async () => {
  await cleanupTestData();
  await api.stop();
});

describe("GET /profile/:username/games", () => {
  test("first page: newest first, default limit 20, server-computed items, a cursor", async () => {
    const res = await games(me.username, opp);
    expect(res.status).toBe(200);
    const { items, nextCursor } = res.body.data;
    expect(items).toHaveLength(20);
    expect(items.map((g: any) => g.gameId)).toEqual(expected.slice(0, 20));
    expect(items[0]).toEqual({
      gameId: expected[0],
      mode: "SPRINT_DUEL",
      opponent: { username: opp.username },
      myScore: 41,
      opponentScore: 0,
      outcome: "WIN",
      ratingDelta: 16,
      endedAt: new Date(BASE + 41 * 60_000).toISOString(),
    });
    expect(typeof nextCursor).toBe("string");
    expect(nextCursor).toMatch(/^[A-Za-z0-9_-]+$/); // opaque, URL-safe
  });

  test("middle and last page; nextCursor is null at the end", async () => {
    const first = (await games(me.username, me, "?limit=20")).body.data;
    const middle = (await games(me.username, me, `?limit=20&cursor=${first.nextCursor}`)).body.data;
    expect(middle.items.map((g: any) => g.gameId)).toEqual(expected.slice(20, 40));
    expect(middle.nextCursor).not.toBeNull();
    const last = (await games(me.username, me, `?limit=20&cursor=${middle.nextCursor}`)).body.data;
    expect(last.items.map((g: any) => g.gameId)).toEqual(expected.slice(40, 45));
    expect(last.nextCursor).toBeNull();
  });

  test("an exactly-full last page still ends with nextCursor null", async () => {
    const page = (await games(me.username, me, "?limit=45")).body.data;
    expect(page.items).toHaveLength(45);
    expect(page.nextCursor).toBeNull();
  });

  test("ties on endedAt are ordered by gameId and never split into duplicates or gaps", async () => {
    const pages = await pageAll(me.username, 1);
    expect(pages.flatMap((p) => p.items.map((g: any) => g.gameId))).toEqual(expected);
  });

  test("45 games, 20 at a time: exactly 45 unique ids, in order", async () => {
    const pages = await pageAll(me.username, 20);
    expect(pages.map((p) => p.items.length)).toEqual([20, 20, 5]);
    const ids = pages.flatMap((p) => p.items.map((g: any) => g.gameId));
    expect(new Set(ids).size).toBe(45);
    expect(ids).toEqual(expected);
  });

  test("a game saved between page 1 and page 2 is neither repeated nor causes a skip", async () => {
    let inserted: string | null = null;
    const pages = await pageAll(me.username, 20, async (pageNo) => {
      if (pageNo !== 1) return;
      const g = await createFinishedGame({ winner: { id: me.id, correct: 99, wrong: 0 }, loser: { id: opp.id, correct: 0, wrong: 0 } });
      inserted = g.id; // newest of all: it belongs before page 1, which was already read
    });
    const ids = pages.flatMap((p) => p.items.map((g: any) => g.gameId));
    expect(ids).toEqual(expected); // OFFSET would have repeated expected[19] on page 2
    expect(ids).not.toContain(inserted);
    // and the next fresh read shows it first
    expect((await games(me.username, me, "?limit=1")).body.data.items[0].gameId).toBe(inserted);
    expected = [inserted!, ...expected];
  });

  test("empty history: no items, no cursor", async () => {
    const fresh = await createUser(api, "histnone");
    expect((await games(fresh.username, me)).body.data).toEqual({ items: [], nextCursor: null });
  });

  test("the profile's recentGames is the first page, with its cursor", async () => {
    const p = (await api.get(`/api/v1/profile/${me.username}`, me.token)).body.data.profile;
    expect(p.recentGames.map((g: any) => g.gameId)).toEqual(expected.slice(0, 20));
    const second = (await games(me.username, me, `?cursor=${p.gamesNextCursor}`)).body.data;
    expect(second.items.map((g: any) => g.gameId)).toEqual(expected.slice(20, 40));
  });

  test("invalid cursor -> 400", async () => {
    for (const bad of ["not-a-cursor", "%%%", encodeURIComponent(btoa("{}")), encodeHistoryCursor({ endedAt: new Date(), gameId: "x" as any })]) {
      const res = await games(me.username, me, `?cursor=${bad}`);
      expect(res.status).toBe(400);
      expect(res.body.message).toContain("cursor");
    }
  });

  test("limit over 50 -> 400 (not clamped); 50 is fine; 0 and non-numbers -> 400", async () => {
    const over = await games(me.username, me, "?limit=51");
    expect(over.status).toBe(400);
    expect(over.body.message).toContain("at most 50");
    expect((await games(me.username, me, "?limit=50")).body.data.items).toHaveLength(46);
    expect((await games(me.username, me, "?limit=0")).status).toBe(400);
    expect((await games(me.username, me, "?limit=ten")).status).toBe(400);
  });

  test("unknown user -> 404; no token -> 401", async () => {
    expect((await games("no_such_user_zzz", me)).status).toBe(404);
    expect((await api.get(`/api/v1/profile/${me.username}/games`)).status).toBe(401);
  });
});
