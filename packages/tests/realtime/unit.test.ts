import { describe, expect, test } from "bun:test";
import { HashRing, gameIdFromState } from "@repo/redis";
import {
  clientMessageSchema,
  frame,
  gameServerMessageSchema,
  gatewayMessageSchema,
  parseMessage,
} from "@repo/validators";
import { TokenBucket } from "gateway-server/lib/rate-limit.ts";
import { findPairs, ratingWindow, type QueueEntry } from "matchmaker/matcher";
import { WaitStats } from "matchmaker/metrics";

const entry = (userId: string, rating: number, joinedAt: number): QueueEntry => ({ userId, rating, joinedAt });

describe("ratingWindow", () => {
  test("grows 25/s from 50, capped at 400, anyone after 20 s", () => {
    expect(ratingWindow(0)).toBe(50);
    expect(ratingWindow(4_000)).toBe(150);
    expect(ratingWindow(14_000)).toBe(400);
    expect(ratingWindow(19_999)).toBe(400);
    expect(ratingWindow(20_000)).toBe(Infinity);
  });
});

describe("findPairs", () => {
  test("1000 vs 1500 is not matched in the first 14 s (nor before 20 s)", () => {
    const q = [entry("a", 1000, 0), entry("b", 1500, 0)];
    for (const t of [0, 5_000, 14_000, 19_999]) expect(findPairs(q, t)).toEqual([]);
    expect(findPairs(q, 20_000)).toHaveLength(1);
  });

  test("prefers the closest rating", () => {
    const q = [entry("a", 1000, 0), entry("far", 1040, 1), entry("near", 1010, 2)];
    const pairs = findPairs(q, 1_000);
    expect(pairs.map(([x, y]) => [x.userId, y.userId])).toEqual([["a", "near"]]);
  });

  test("the window is exclusive", () => {
    expect(findPairs([entry("a", 1000, 0), entry("b", 1050, 0)], 0)).toEqual([]);
    expect(findPairs([entry("a", 1000, 0), entry("b", 1049, 0)], 0)).toHaveLength(1);
  });

  test("oldest user picks first; nobody is matched twice in a tick", () => {
    const q = [entry("old", 1000, 0), entry("x", 1005, 100), entry("y", 1006, 200), entry("z", 2000, 300)];
    const pairs = findPairs(q, 1_000);
    expect(pairs.map(([a, b]) => [a.userId, b.userId])).toEqual([["old", "x"]]);
    const ids = pairs.flat().map((e) => e.userId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("ties on distance go to whoever waited longer", () => {
    const q = [entry("u", 1000, 0), entry("young", 1010, 500), entry("old", 990, 100)];
    expect(findPairs(q, 1_000)[0]![1].userId).toBe("old");
  });

  test("pairs many users", () => {
    const q = Array.from({ length: 10 }, (_, i) => entry(`u${i}`, 1000 + i, i));
    expect(findPairs(q, 1_000)).toHaveLength(5);
  });
});

describe("HashRing", () => {
  test("empty ring has no owner", () => {
    expect(new HashRing([]).lookup("g")).toBeNull();
  });

  test("same nodes (any order) -> same owner", () => {
    const a = new HashRing(["gs-1", "gs-2", "gs-3"]);
    const b = new HashRing(["gs-3", "gs-1", "gs-2"]);
    for (let i = 0; i < 100; i++) expect(a.lookup(`game-${i}`)).toBe(b.lookup(`game-${i}`));
  });

  test("spreads games and moves only ~1/N when a node is added", () => {
    const three = new HashRing(["gs-1", "gs-2", "gs-3"]);
    const four = new HashRing(["gs-1", "gs-2", "gs-3", "gs-4"]);
    const counts: Record<string, number> = {};
    let moved = 0;
    const N = 3000;
    for (let i = 0; i < N; i++) {
      const owner = three.lookup(`g${i}`)!;
      counts[owner] = (counts[owner] ?? 0) + 1;
      if (four.lookup(`g${i}`) !== owner) moved++;
    }
    for (const c of Object.values(counts)) expect(c).toBeGreaterThan(N / 3 / 2);
    expect(moved / N).toBeLessThan(0.4);
  });
});

describe("TokenBucket", () => {
  test("allows a burst of 20, then 10/s", () => {
    const bucket = new TokenBucket(10, 20, 0);
    let ok = 0;
    for (let i = 0; i < 30; i++) if (bucket.take(0)) ok++;
    expect(ok).toBe(20);
    expect(bucket.take(50)).toBe(false); // half a token
    expect(bucket.take(100)).toBe(true);
    let later = 0;
    for (let i = 0; i < 20; i++) if (bucket.take(1_100)) later++;
    expect(later).toBe(10);
  });
});

describe("protocol", () => {
  test("parses valid client messages", () => {
    expect(parseMessage(clientMessageSchema, '{"t":"MM_SEARCH"}')).toEqual({ t: "MM_SEARCH" });
    expect(parseMessage(clientMessageSchema, '{"t":"MM_CANCEL","d":{}}')).toEqual({ t: "MM_CANCEL", d: {} });
    expect(parseMessage(clientMessageSchema, '{"t":"ANSWER","d":{"gid":"g","qid":"0","answer":42}}')).toEqual({
      t: "ANSWER",
      d: { gid: "g", qid: "0", answer: 42 },
    });
  });

  test("rejects bad frames", () => {
    for (const raw of ["", "nope", "{}", '{"t":"HACK"}', '{"t":"ANSWER","d":{"gid":"g","qid":"0","answer":"42"}}']) {
      expect(parseMessage(clientMessageSchema, raw)).toBeNull();
    }
  });

  test("internal messages", () => {
    const create = { t: "CREATE_ROOM", d: { gid: "g", seed: 1, durationMs: 60000, players: [{ uid: "a", rating: 1000 }, { uid: "b", rating: 1100 }] } };
    expect(parseMessage(gameServerMessageSchema, JSON.stringify(create))).toEqual(create as any);
    const oneplayer = { ...create, d: { ...create.d, players: [create.d.players[0]] } };
    expect(parseMessage(gameServerMessageSchema, JSON.stringify(oneplayer))).toBeNull();
    expect(parseMessage(gatewayMessageSchema, '{"t":"DELIVER","d":{"to":["a"],"frame":"x"}}')).not.toBeNull();
    expect(parseMessage(gatewayMessageSchema, '{"t":"DELIVER","d":{"to":[],"frame":"x"}}')).toBeNull();
  });

  test("frame() puts t first (the gateway peeks at it)", () => {
    expect(frame("ONLINE", { count: 3, users: ["a"] })).toBe('{"t":"ONLINE","d":{"count":3,"users":["a"]}}');
  });

  test("gameIdFromState", () => {
    expect(gameIdFromState("playing:abc")).toBe("abc");
    expect(gameIdFromState("searching")).toBeNull();
    expect(gameIdFromState(null)).toBeNull();
  });
});

describe("WaitStats", () => {
  test("percentiles", () => {
    const s = new WaitStats();
    expect(s.percentile(50)).toBeNull();
    for (let i = 1; i <= 100; i++) s.record(i);
    expect(s.summary()).toEqual({ count: 100, p50: 50, p95: 95 });
  });
});
