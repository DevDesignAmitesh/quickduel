import { QuestionManager } from "./questions.ts";
import { gameIdToSeed } from "./random.ts";
import type {
  CreateRoomInput,
  Player,
  Room,
  RoomStatus,
  RoomUpdate,
  Score,
  Standings,
  Timer,
} from "./types.ts";

export const MAX_PLAYERS = 2; // 1v1

export function toScore(p: Player): Score {
  return {
    ...p,
    averageAnswerMs: p.correct > 0 ? p.sumAnswerMs / p.correct : null,
  };
}

/** Best first: more correct, then fewer wrong, then less total time. */
function compareScores(a: Score, b: Score): number {
  return (
    b.correct - a.correct || a.wrong - b.wrong || a.sumAnswerMs - b.sumAnswerMs
  );
}

/**
 * In-memory rooms (one per live game). Use `RoomManager.getInstance()`.
 * Time-based methods take an optional `now` (ms) so callers and tests control the clock.
 */
export class RoomManager {
  private static instance: RoomManager | null = null;

  private readonly rooms = new Map<string, Room>();

  /** Prefer getInstance(); a separate instance is for running two game servers in one process (tests). */
  constructor(
    private readonly questions = QuestionManager.getInstance(),
  ) {}

  static getInstance(): RoomManager {
    if (!RoomManager.instance) RoomManager.instance = new RoomManager();
    return RoomManager.instance;
  }

  /** Throws if a room with this id already exists. */
  createRoom({
    id,
    durationMs,
    seed,
    now = Date.now(),
  }: CreateRoomInput): Room {
    if (this.rooms.has(id)) throw new Error(`room ${id} already exists`);
    const room: Room = {
      id,
      seed: seed ?? gameIdToSeed(id),
      endAt: now + durationMs,
      status: "LIVE",
      players: {},
    };
    this.rooms.set(id, room);
    return room;
  }

  /**
   * Puts back a room rebuilt from a snapshot (crash takeover). Throws if the id is taken.
   * JSON turns Infinity into null, so a missing fastestAnswerMs becomes Infinity again.
   */
  restoreRoom(room: Room): Room {
    if (this.rooms.has(room.id)) throw new Error(`room ${room.id} already exists`);
    const players: Record<string, Player> = {};
    for (const [uid, p] of Object.entries(room.players)) {
      players[uid] = { ...p, fastestAnswerMs: typeof p.fastestAnswerMs === "number" ? p.fastestAnswerMs : Infinity };
    }
    const restored: Room = { id: room.id, seed: room.seed, endAt: room.endAt, status: room.status, players };
    this.rooms.set(room.id, restored);
    return restored;
  }

  getRoom(id: string): Room | null {
    return this.rooms.get(id) ?? null;
  }

  getAllRooms(status?: RoomStatus): Room[] {
    const all = [...this.rooms.values()];
    return status ? all.filter((r) => r.status === status) : all;
  }

  updateRoom(id: string, update: RoomUpdate): Room | null {
    const room = this.rooms.get(id);
    if (!room) return null;
    Object.assign(room, update);
    return room;
  }

  /** Removes the room, and its questions if no other room shares the seed. */
  deleteRoom(id: string): boolean {
    const room = this.rooms.get(id);
    if (!room) return false;
    this.rooms.delete(id);
    if (!this.getAllRooms().some((r) => r.seed === room.seed))
      this.questions.deleteSeed(room.seed);
    return true;
  }

  getScore(roomId: string, userId: string): Score | null {
    const player = this.rooms.get(roomId)?.players[userId];
    return player ? toScore(player) : null;
  }

  getScores(roomId: string): Score[] {
    const room = this.rooms.get(roomId);
    return room ? Object.values(room.players).map(toScore) : [];
  }

  /** Game clock, plus time spent on the user's current question if `userId` is given. */
  getTimer(roomId: string, userId?: string, now = Date.now()): Timer | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const player = userId ? room.players[userId] : undefined;
    return {
      endAt: room.endAt,
      remainingMs: room.status === "ENDED" ? 0 : Math.max(0, room.endAt - now),
      questionElapsedMs: player ? Math.max(0, now - player.qStartedAt) : null,
    };
  }

  /** Ranking and winner; a draw when the top two tie on correct and wrong. */
  getStandings(roomId: string): Standings | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const ranking = Object.values(room.players)
      .map(toScore)
      .sort(compareScores);
    const [first, second] = ranking;
    const draw =
      !first ||
      (second &&
        first.correct === second.correct &&
        first.wrong === second.wrong);
    return { ranking, winnerId: draw ? null : first.userId };
  }

  /** Marks the room ENDED (idempotent) and returns the final standings. */
  endRoom(id: string): Standings | null {
    const room = this.rooms.get(id);
    if (!room) return null;
    room.status = "ENDED";
    return this.getStandings(id);
  }

  /** True once the clock has run out (ends the room as a side effect). */
  isOver(room: Room, now = Date.now()): boolean {
    if (room.status === "LIVE" && now >= room.endAt) room.status = "ENDED";
    return room.status === "ENDED";
  }

  /** Ends every LIVE room whose time is up; returns their ids. Call from a ticker. */
  endExpiredRooms(now = Date.now()): string[] {
    const ended: string[] = [];
    for (const room of this.rooms.values()) {
      if (room.status === "LIVE" && now >= room.endAt) {
        room.status = "ENDED";
        ended.push(room.id);
      }
    }
    return ended;
  }

  /** Test helper. */
  clear(): void {
    this.rooms.clear();
  }
}
