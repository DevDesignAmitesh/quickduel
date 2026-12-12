import { checkAnswer, QuestionManager, toPublicQuestion } from "./questions.ts";
import { MAX_PLAYERS, RoomManager, toScore } from "./rooms.ts";
import type { JoinResult, Player, SubmitResult } from "./types.ts";

/** Answers faster than this after the question was sent are rejected as bots/replays. */
export const MIN_ANSWER_MS = 150;

function newPlayer(userId: string, now: number): Player {
  return {
    userId,
    qIndex: 0,
    qStartedAt: now,
    attempts: 0,
    correct: 0,
    wrong: 0,
    connected: true,
    totalAttempts: 0,
    sumAnswerMs: 0,
    fastestAnswerMs: Infinity,
  };
}

/** Player actions inside a room. Use `PlayerManager.getInstance()`. */
export class PlayerManager {
  private static instance: PlayerManager | null = null;

  /** Prefer getInstance(); pass a separate RoomManager to run two game servers in one process (tests). */
  constructor(
    private readonly rooms = RoomManager.getInstance(),
    private readonly questions = QuestionManager.getInstance(),
  ) {}

  static getInstance(): PlayerManager {
    if (!PlayerManager.instance) PlayerManager.instance = new PlayerManager();
    return PlayerManager.instance;
  }

  /**
   * Joins a LIVE room, or reconnects a player already in it (score kept).
   * Returns the question the player is on.
   */
  join(roomId: string, userId: string, now = Date.now()): JoinResult {
    const room = this.rooms.getRoom(roomId);
    if (!room) return { ok: false, reason: "ROOM_NOT_FOUND" };
    if (this.rooms.isOver(room, now)) return { ok: false, reason: "GAME_ENDED" };

    const existing = room.players[userId];
    if (existing) {
      existing.connected = true;
      const question = this.questions.getQuestion(room.seed, existing.qIndex);
      return { ok: true, player: existing, question: toPublicQuestion(question), rejoined: true };
    }

    if (Object.keys(room.players).length >= MAX_PLAYERS) return { ok: false, reason: "ROOM_FULL" };

    const player = newPlayer(userId, now);
    room.players[userId] = player;
    const question = this.questions.getQuestion(room.seed, 0);
    return { ok: true, player, question: toPublicQuestion(question), rejoined: false };
  }

  /**
   * Checks an answer to the player's current question.
   * Right: stats updated, moves to the next question (returned).
   * Wrong: counted, the player stays on the same question.
   */
  submitAnswer(roomId: string, userId: string, answer: number, now = Date.now()): SubmitResult {
    const room = this.rooms.getRoom(roomId);
    if (!room) return { ok: false, reason: "ROOM_NOT_FOUND" };
    const player = room.players[userId];
    if (!player) return { ok: false, reason: "NOT_IN_ROOM" };
    if (this.rooms.isOver(room, now)) return { ok: false, reason: "GAME_ENDED" };

    const elapsed = now - player.qStartedAt;
    if (elapsed < MIN_ANSWER_MS) return { ok: false, reason: "TOO_FAST" };

    player.totalAttempts++;
    const question = this.questions.getQuestion(room.seed, player.qIndex);

    if (!checkAnswer(question, answer)) {
      player.wrong++;
      player.attempts++;
      return { ok: true, correct: false, attempts: player.attempts, score: toScore(player) };
    }

    player.correct++;
    player.sumAnswerMs += elapsed;
    player.fastestAnswerMs = Math.min(player.fastestAnswerMs, elapsed);
    player.qIndex++;
    player.qStartedAt = now;
    player.attempts = 0;

    const next = this.questions.getQuestion(room.seed, player.qIndex);
    return { ok: true, correct: true, next: toPublicQuestion(next), score: toScore(player) };
  }

  /** Marks the player disconnected; their score stays so they can rejoin. */
  leave(roomId: string, userId: string): boolean {
    const player = this.rooms.getRoom(roomId)?.players[userId];
    if (!player) return false;
    player.connected = false;
    return true;
  }
}
