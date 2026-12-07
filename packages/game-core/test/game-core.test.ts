import { beforeEach, describe, expect, test } from "bun:test";
import {
  checkAnswer,
  gameIdToSeed,
  generateQuestion,
  MAX_SEED,
  MIN_ANSWER_MS,
  PlayerManager,
  QuestionManager,
  RoomManager,
} from "../src/index.ts";

const rooms = RoomManager.getInstance();
const players = PlayerManager.getInstance();
const questions = QuestionManager.getInstance();
const T0 = 1_000_000;

beforeEach(() => {
  rooms.clear();
  questions.clear();
});

/** Answer the player's current question correctly at time `at`. */
function answerRight(roomId: string, userId: string, at: number) {
  const room = rooms.getRoom(roomId)!;
  const q = questions.getQuestion(room.seed, room.players[userId]!.qIndex);
  return players.submitAnswer(roomId, userId, q.answer, at);
}

describe("questions", () => {
  test("seed is deterministic, in range, and rarely collides", () => {
    expect(gameIdToSeed("game-1")).toBe(gameIdToSeed("game-1"));
    const seeds = new Set<number>();
    for (let i = 0; i < 10_000; i++) {
      const s = gameIdToSeed(crypto.randomUUID());
      expect(s).toBeGreaterThanOrEqual(1);
      expect(s).toBeLessThanOrEqual(MAX_SEED);
      seeds.add(s);
    }
    expect(seeds.size).toBeGreaterThan(9_990); // 4-digit seeds would give at most 9,000
    expect(gameIdToSeed("x", 1000, 9999)).toBeLessThanOrEqual(9999); // custom range still works
  });

  test("large seeds still give valid questions", () => {
    const q = generateQuestion(MAX_SEED, 10_000);
    expect(q).toEqual(generateQuestion(MAX_SEED, 10_000));
    expect(checkAnswer(q, q.answer)).toBe(true);
  });

  test("same seed + index -> same question; different index -> own stream", () => {
    expect(generateQuestion(4242, 3)).toEqual(generateQuestion(4242, 3));
    expect(generateQuestion(4242, 3)).not.toEqual(generateQuestion(4242, 4));
  });

  test("every operator yields a whole, non-negative answer", () => {
    for (let i = 0; i < 500; i++) {
      const q = generateQuestion(1234, i, ["+", "-", "*", "/"]);
      expect(Number.isInteger(q.answer)).toBe(true);
      expect(q.answer).toBeGreaterThanOrEqual(0);
      expect(checkAnswer(q, q.answer)).toBe(true);
      expect(checkAnswer(q, q.answer + 1)).toBe(false);
    }
  });

  test("manager caches by seed, serves next, deletes seed", () => {
    const q0 = questions.getQuestion(77, 0);
    expect(questions.getQuestion(77, 0)).toBe(q0);
    expect(questions.getNextQuestion(77, 0).index).toBe(1);
    expect(questions.getQuestionsBySeed(77).map((q) => q.index)).toEqual([0, 1]);
    expect(questions.deleteSeed(77)).toBe(true);
    expect(questions.hasSeed(77)).toBe(false);
  });
});

describe("rooms", () => {
  test("create / get / update / delete", () => {
    const room = rooms.createRoom({ id: "g1", durationMs: 60_000, now: T0 });
    expect(room).toMatchObject({ id: "g1", status: "LIVE", endAt: T0 + 60_000, seed: gameIdToSeed("g1") });
    expect(() => rooms.createRoom({ id: "g1", durationMs: 1 })).toThrow();
    expect(rooms.getAllRooms("LIVE")).toHaveLength(1);
    expect(rooms.updateRoom("g1", { endAt: T0 + 5 })?.endAt).toBe(T0 + 5);
    expect(rooms.deleteRoom("g1")).toBe(true);
    expect(rooms.getRoom("g1")).toBeNull();
  });

  test("deleting a room keeps questions another room with the same seed uses", () => {
    rooms.createRoom({ id: "a", durationMs: 1000, seed: 5000 });
    rooms.createRoom({ id: "b", durationMs: 1000, seed: 5000 });
    questions.getQuestion(5000, 0);
    rooms.deleteRoom("a");
    expect(questions.hasSeed(5000)).toBe(true);
    rooms.deleteRoom("b");
    expect(questions.hasSeed(5000)).toBe(false);
  });

  test("timer counts down and per-user question time", () => {
    rooms.createRoom({ id: "g", durationMs: 60_000, now: T0 });
    players.join("g", "u1", T0);
    expect(rooms.getTimer("g", "u1", T0 + 10_000)).toEqual({
      endAt: T0 + 60_000,
      remainingMs: 50_000,
      questionElapsedMs: 10_000,
    });
    expect(rooms.getTimer("g", undefined, T0 + 99_000)?.remainingMs).toBe(0);
  });

  test("endExpiredRooms ends only rooms whose time is up", () => {
    rooms.createRoom({ id: "short", durationMs: 1000, now: T0 });
    rooms.createRoom({ id: "long", durationMs: 60_000, now: T0 });
    expect(rooms.endExpiredRooms(T0 + 2000)).toEqual(["short"]);
    expect(rooms.getRoom("long")?.status).toBe("LIVE");
  });
});

describe("players", () => {
  beforeEach(() => {
    rooms.createRoom({ id: "g", durationMs: 60_000, now: T0 });
  });

  test("join: first question, room full at 2, rejoin keeps progress", () => {
    const j = players.join("g", "u1", T0);
    expect(j.ok && j.question.index).toBe(0);
    expect(j.ok && "answer" in j.question).toBe(false); // answer never leaves the server
    players.join("g", "u2", T0);
    expect(players.join("g", "u3", T0)).toEqual({ ok: false, reason: "ROOM_FULL" });

    answerRight("g", "u1", T0 + 1000);
    players.leave("g", "u1");
    expect(rooms.getScore("g", "u1")?.connected).toBe(false);
    const again = players.join("g", "u1", T0 + 2000);
    expect(again.ok && again.rejoined && again.question.index).toBe(1);
  });

  test("right answer advances and records timing; wrong stays put", () => {
    players.join("g", "u1", T0);
    const wrong = players.submitAnswer("g", "u1", -1, T0 + 500);
    expect(wrong).toMatchObject({ ok: true, correct: false, attempts: 1 });

    const right = answerRight("g", "u1", T0 + 1500);
    expect(right.ok && right.correct && right.next.index).toBe(1);
    expect(rooms.getScore("g", "u1")).toMatchObject({
      correct: 1,
      wrong: 1,
      totalAttempts: 2,
      sumAnswerMs: 1500,
      fastestAnswerMs: 1500,
      averageAnswerMs: 1500,
    });
    expect(rooms.getRoom("g")?.players.u1?.attempts).toBe(0);
  });

  test("rejects too-fast, not-in-room and after the clock runs out", () => {
    players.join("g", "u1", T0);
    expect(players.submitAnswer("g", "u1", 0, T0 + MIN_ANSWER_MS - 1)).toEqual({ ok: false, reason: "TOO_FAST" });
    expect(players.submitAnswer("g", "ghost", 0, T0 + 1000)).toEqual({ ok: false, reason: "NOT_IN_ROOM" });
    expect(answerRight("g", "u1", T0 + 60_000)).toEqual({ ok: false, reason: "GAME_ENDED" });
    expect(rooms.getRoom("g")?.status).toBe("ENDED");
    expect(players.join("g", "u2", T0 + 61_000)).toEqual({ ok: false, reason: "GAME_ENDED" });
  });

  test("standings: winner by correct, then fewer wrong; otherwise draw", () => {
    players.join("g", "u1", T0);
    players.join("g", "u2", T0);
    answerRight("g", "u1", T0 + 1000);
    expect(rooms.endRoom("g")?.winnerId).toBe("u1");

    rooms.clear();
    rooms.createRoom({ id: "d", durationMs: 60_000, now: T0 });
    players.join("d", "u1", T0);
    players.join("d", "u2", T0);
    expect(rooms.getStandings("d")?.winnerId).toBeNull();
  });
});
