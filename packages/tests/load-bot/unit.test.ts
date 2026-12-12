import { describe, expect, test } from "bun:test";
import { chooseAnswer, solveQuestion } from "load-bot/answer";
import { isLocalDatabaseUrl, isLocalUrl } from "load-bot/safety";
import { LoadStats, mergeReports } from "load-bot/stats";
import { standardNormal, thinkTimeSampler } from "load-bot/think";

/** Deterministic uniform [0, 1) so the statistics checks never flake. */
function seeded(seed = 1): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

describe("think time (log-normal)", () => {
  test("standard normal: mean ~0, variance ~1", () => {
    const r = seeded(7);
    const xs = Array.from({ length: 50_000 }, () => standardNormal(r));
    const m = mean(xs);
    expect(Math.abs(m)).toBeLessThan(0.02);
    expect(Math.abs(mean(xs.map((x) => (x - m) ** 2)) - 1)).toBeLessThan(0.03);
  });

  test("mean is about the requested 2 s; right-skewed (median below mean)", () => {
    const sample = thinkTimeSampler({ meanMs: 2_000, sigma: 0.5, minMs: 0, maxMs: Infinity, random: seeded(3) });
    const xs = Array.from({ length: 50_000 }, sample);
    expect(mean(xs)).toBeGreaterThan(1_900);
    expect(mean(xs)).toBeLessThan(2_100);
    const median = [...xs].sort((a, b) => a - b)[xs.length / 2]!;
    // log-normal median = exp(mu) = mean · exp(-sigma²/2) ≈ 1765
    expect(median).toBeGreaterThan(1_700);
    expect(median).toBeLessThan(1_830);
  });

  test("floor and cap are respected (the floor stays above the 150 ms TOO_FAST check)", () => {
    const sample = thinkTimeSampler({ meanMs: 300, sigma: 1.5, random: seeded(9) });
    const xs = Array.from({ length: 20_000 }, sample);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(200);
    expect(Math.max(...xs)).toBeLessThanOrEqual(15_000);
  });
});

describe("answers", () => {
  const q = (topOperand: number, bottomOperand: number, operator: "+" | "-" | "*" | "/") => ({
    id: "0",
    index: 0,
    topOperand,
    bottomOperand,
    operator,
  });

  test("computed from the operands", () => {
    expect(solveQuestion(q(47, 38, "+"))).toBe(85);
    expect(solveQuestion(q(91, 19, "-"))).toBe(72);
    expect(solveQuestion(q(23, 7, "*"))).toBe(161);
    expect(solveQuestion(q(84, 7, "/"))).toBe(12);
  });

  test("accuracy 1 is always right, 0 is never right", () => {
    const r = seeded(5);
    for (let i = 0; i < 500; i++) {
      expect(chooseAnswer(q(12, 30, "+"), 1, r)).toBe(42);
      expect(chooseAnswer(q(12, 30, "+"), 0, r)).not.toBe(42);
    }
  });

  test("90% accuracy is ~90% right; wrong answers are near misses", () => {
    const r = seeded(11);
    const answers = Array.from({ length: 20_000 }, () => chooseAnswer(q(50, 25, "+"), 0.9, r));
    const right = answers.filter((a) => a === 75).length / answers.length;
    expect(right).toBeGreaterThan(0.89);
    expect(right).toBeLessThan(0.91);
    for (const a of answers) expect(Math.abs(a - 75)).toBeLessThanOrEqual(3);
  });
});

describe("safety", () => {
  test("only local gateway URLs skip the warning", () => {
    for (const u of ["ws://localhost:8080", "ws://127.0.0.1:8080", "ws://[::1]:8080", "ws://games.test"]) expect(isLocalUrl(u)).toBe(true);
    for (const u of ["wss://games-ws-be.amitesh.work", "ws://10.0.0.5:8080", "not a url"]) expect(isLocalUrl(u)).toBe(false);
  });

  test("seeding refuses databases that don't look local", () => {
    expect(isLocalDatabaseUrl("postgresql://postgres:postgres@localhost:5432/games")).toBe(true);
    expect(isLocalDatabaseUrl("postgresql://u:p@postgres:5432/games")).toBe(true);
    expect(isLocalDatabaseUrl("postgresql://u:p@ep-cool-1.ap-southeast-1.aws.neon.tech/neondb")).toBe(false);
    expect(isLocalDatabaseUrl(undefined)).toBe(false);
  });
});

describe("stats", () => {
  test("processes merge by adding counts and histograms", () => {
    const a = new LoadStats();
    const b = new LoadStats();
    a.gamesFinished = 4;
    a.error("TOO_FAST");
    b.error("TOO_FAST");
    b.error("DISCONNECT");
    for (let i = 0; i < 99; i++) a.answerRtt.record(8);
    b.answerRtt.record(400);
    const m = mergeReports([a.report(), b.report()]);
    expect(m.gamesFinished).toBe(4);
    expect(m.errors).toEqual({ TOO_FAST: 2, DISCONNECT: 1 });
    expect(m.answerRtt.reduce((x, y) => x + y, 0)).toBe(100);
  });
});
