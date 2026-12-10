import {
  PlayerManager,
  QuestionManager,
  RoomManager,
  toPublicQuestion,
  type PublicQuestion,
  type Room,
  type Standings,
} from "@repo/game-core";
import { RedisManager, rtChannels, rtKeys, rtScripts, rtTtl } from "@repo/redis";
import {
  frame,
  gameServerMessageSchema,
  parseMessage,
  type ClientQuestion,
  type ErrorCode,
  type GameServerMessage,
  type PersistGameJob,
  type PlayerState,
} from "@repo/validators";
import type { Redis } from "ioredis";
import type { PersistQueue } from "./persist.ts";
import { flush, type Outgoing } from "./sender.ts";

type Msg<T extends GameServerMessage["t"]> = Extract<GameServerMessage, { t: T }>["d"];

type RoomMeta = {
  players: Record<string, { rating: number; username: string | null }>;
  durationMs: number;
  startedAt: number;
  /** last time the players' `playing:{gid}` TTL was re-armed */
  refreshedAt: number;
};

type Finished = { standings: Standings; endedAt: number; deleteAt: number };

export type GameServerOptions = {
  nodeId: string;
  persist: PersistQueue;
  redis?: Redis;
  tickMs?: number;
  /** how long an ended room stays (memory + snapshot) for reconnects / the result page */
  keepEndedMs?: number;
};

/** What the client may see of a question: no answer, no seed. */
function toClientQuestion(q: PublicQuestion): ClientQuestion {
  return { id: String(q.index), index: q.index, topOperand: q.topOperand, bottomOperand: q.bottomOperand, operator: q.operator };
}

function playerStates(room: Room): PlayerState[] {
  return Object.values(room.players).map((p) => ({
    uid: p.userId,
    correct: p.correct,
    wrong: p.wrong,
    connected: p.connected,
  }));
}

/**
 * Game server (spec 13 §3): owns the rooms the hash ring assigns to it.
 * Messages arrive on `gs:{nodeId}`; frames leave through the players' gateways.
 */
export class GameServer {
  readonly nodeId: string;
  private readonly redis: Redis;
  private readonly persist: PersistQueue;
  private readonly rooms = RoomManager.getInstance();
  private readonly players = PlayerManager.getInstance();
  private readonly questions = QuestionManager.getInstance();
  private readonly meta = new Map<string, RoomMeta>();
  private readonly finished = new Map<string, Finished>();
  private readonly chains = new Map<string, Promise<void>>();
  private readonly tickMs: number;
  private readonly keepEndedMs: number;
  private subscriber: Redis | null = null;
  private ticker: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(opts: GameServerOptions) {
    this.nodeId = opts.nodeId;
    this.persist = opts.persist;
    this.redis = opts.redis ?? RedisManager.getInstance().client;
    this.tickMs = opts.tickMs ?? 250;
    this.keepEndedMs = opts.keepEndedMs ?? rtTtl.roomAfterEnd * 1000;
  }

  // ---------- lifecycle ----------

  async start(): Promise<void> {
    this.stopped = false;
    this.subscriber = this.redis.duplicate();
    this.subscriber.on("error", (err) => console.error("[game-server] subscriber:", err.message));
    this.subscriber.on("message", (_channel: string, raw: string) => this.onBusMessage(raw));
    await this.subscriber.subscribe(rtChannels.gameServer(this.nodeId));
    this.scheduleTick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.ticker) clearTimeout(this.ticker);
    this.subscriber?.disconnect();
    this.subscriber = null;
    await Promise.allSettled([...this.chains.values()]);
  }

  private scheduleTick() {
    if (this.stopped) return;
    this.ticker = setTimeout(async () => {
      await this.tick().catch((err) => console.error("[game-server] tick failed:", err));
      this.scheduleTick();
    }, this.tickMs);
  }

  // ---------- dispatch ----------

  private onBusMessage(raw: string) {
    const msg = parseMessage(gameServerMessageSchema, raw);
    if (!msg) {
      console.warn("[game-server] dropped invalid message");
      return;
    }
    this.handle(msg);
  }

  /** Handles one message. Work on one room runs in order, so frames never overtake each other. */
  handle(msg: GameServerMessage): Promise<void> {
    return this.serial(msg.d.gid, msg.t, () => {
      switch (msg.t) {
        case "CREATE_ROOM":
          return this.createRoom(msg.d);
        case "ANSWER":
          return this.answer(msg.d);
        case "RESUME":
          return this.resume(msg.d);
        case "LEAVE":
          return this.leave(msg.d);
      }
    });
  }

  private serial(gid: string, label: string, fn: () => Promise<void>): Promise<void> {
    const prev = this.chains.get(gid) ?? Promise.resolve();
    const next = prev.then(fn).catch((err) => console.error(`[game-server] ${label} ${gid} failed:`, err));
    this.chains.set(gid, next);
    next.then(() => {
      if (this.chains.get(gid) === next) this.chains.delete(gid);
    });
    return next;
  }

  // ---------- handlers ----------

  /** §3.3 */
  private async createRoom({ gid, seed, durationMs, players }: Msg<"CREATE_ROOM">): Promise<void> {
    if (this.rooms.getRoom(gid)) return; // duplicate delivery
    const now = Date.now();
    const room = this.rooms.createRoom({ id: gid, seed, durationMs, now });
    this.meta.set(gid, {
      durationMs,
      startedAt: now,
      refreshedAt: now,
      players: Object.fromEntries(players.map((p) => [p.uid, { rating: p.rating, username: p.username ?? null }])),
    });

    const out: Outgoing[] = [];
    for (const p of players) {
      const joined = this.players.join(gid, p.uid, now);
      if (!joined.ok) throw new Error(`join ${p.uid} failed: ${joined.reason}`);
    }
    for (const p of players) {
      out.push(...this.welcome(room, p.uid));
    }
    out.push(this.stateFrame(room));
    console.log(`[game-server] room ${gid}: ${players.map((p) => p.username ?? p.uid).join(" vs ")}`);
    await flush(this.redis, out, this.snapshot(room));
  }

  /** §3.4 */
  private async answer({ uid, gid, qid, answer }: Msg<"ANSWER">): Promise<void> {
    const room = this.rooms.getRoom(gid);
    if (!room) return flush(this.redis, [this.error(uid, "GAME_NOT_FOUND", gid)]);
    const player = room.players[uid];
    if (!player) return flush(this.redis, [this.error(uid, "NOT_IN_GAME", gid)]);
    if (qid !== String(player.qIndex)) return; // stale or duplicate

    const res = this.players.submitAnswer(gid, uid, answer, Date.now());
    if (!res.ok) {
      const code: ErrorCode =
        res.reason === "TOO_FAST" || res.reason === "GAME_ENDED"
          ? res.reason
          : res.reason === "NOT_IN_ROOM"
            ? "NOT_IN_GAME"
            : "GAME_NOT_FOUND";
      return flush(this.redis, [this.error(uid, code, gid)]);
    }

    const out: Outgoing[] = [{ to: [uid], frame: frame("ANSWER_RESULT", { gid, qid, ok: res.correct }) }];
    if (res.correct) out.push({ to: [uid], frame: frame("QUESTION", { gid, question: toClientQuestion(res.next) }) });
    out.push(this.stateFrame(room));
    await flush(this.redis, out, this.snapshot(room));
  }

  /** §3.5: reconnect. */
  private async resume({ uid, gid }: Msg<"RESUME">): Promise<void> {
    const room = this.rooms.getRoom(gid);
    if (!room) return flush(this.redis, [this.error(uid, "GAME_NOT_FOUND", gid)]);

    const finished = this.finished.get(gid);
    if (finished) return flush(this.redis, [this.gameEndFrame(gid, uid, finished.standings)]);

    const joined = this.players.join(gid, uid, Date.now());
    if (!joined.ok) {
      // GAME_ENDED: time ran out but the ticker hasn't finished it yet; GAME_END follows shortly.
      if (joined.reason === "GAME_ENDED") return;
      return flush(this.redis, [this.error(uid, joined.reason === "ROOM_FULL" ? "NOT_IN_GAME" : "GAME_NOT_FOUND", gid)]);
    }
    await flush(this.redis, [...this.welcome(room, uid), this.stateFrame(room)], this.snapshot(room));
  }

  /** §3.5: disconnect. The game keeps running on the timer. */
  private async leave({ uid, gid }: Msg<"LEAVE">): Promise<void> {
    const room = this.rooms.getRoom(gid);
    if (!room || this.finished.has(gid)) return;
    if (!this.players.leave(gid, uid)) return;
    await flush(this.redis, [this.stateFrame(room)], this.snapshot(room));
  }

  // ---------- end of game (§3.6) ----------

  /** Ends rooms whose time is up, and drops ended rooms after `keepEndedMs`. */
  async tick(now = Date.now()): Promise<void> {
    this.rooms.endExpiredRooms(now);
    const work: Promise<void>[] = [];
    for (const room of this.rooms.getAllRooms()) {
      if (!this.meta.has(room.id)) continue; // not one of ours
      const finished = this.finished.get(room.id);
      if (finished) {
        if (now >= finished.deleteAt) {
          this.rooms.deleteRoom(room.id);
          this.meta.delete(room.id);
          this.finished.delete(room.id);
        }
        continue;
      }
      // ENDED also covers rooms that a late answer ended (isOver) before this tick saw them.
      if (room.status === "ENDED" || now >= room.endAt) {
        work.push(this.serial(room.id, "finish", () => this.finish(room.id, now)));
        continue;
      }
      const meta = this.meta.get(room.id)!;
      if (now - meta.refreshedAt >= rtTtl.playingRefreshMs) {
        meta.refreshedAt = now;
        work.push(this.refreshPlaying(room));
      }
    }
    await Promise.all(work);
  }

  /**
   * Keeps `user:{uid}:state` alive while the room runs: the claim set it for
   * `rtTtl.playing` seconds, which a longer game (or a slow worker) would outlive.
   */
  private async refreshPlaying(room: Room): Promise<void> {
    await Promise.all(
      Object.keys(room.players).map((uid) =>
        rtScripts.expireIfEquals(this.redis, rtKeys.userState(uid), `playing:${room.id}`, rtTtl.playing),
      ),
    );
  }

  private async finish(gid: string, now: number): Promise<void> {
    if (this.finished.has(gid)) return;
    const room = this.rooms.getRoom(gid);
    const meta = this.meta.get(gid);
    const standings = this.rooms.endRoom(gid);
    if (!room || !meta || !standings) return;

    // Queue first: if Redis hiccups, the next tick retries and nobody saw GAME_END yet.
    await this.persist.add(this.persistJob(room, meta, standings, now));
    this.finished.set(gid, { standings, endedAt: now, deleteAt: now + this.keepEndedMs });

    const out = Object.keys(room.players).map((uid) => this.gameEndFrame(gid, uid, standings));
    console.log(`[game-server] room ${gid} ended: ${standings.winnerId ? `winner ${standings.winnerId}` : "draw"}`);
    await flush(this.redis, out, this.snapshot(room, Math.ceil(this.keepEndedMs / 1000)));
  }

  private persistJob(room: Room, meta: RoomMeta, standings: Standings, endedAt: number): PersistGameJob {
    return {
      gid: room.id,
      seed: room.seed,
      mode: "SPRINT_DUEL",
      startedAt: meta.startedAt,
      endedAt,
      durationMs: meta.durationMs,
      winnerId: standings.winnerId,
      players: standings.ranking.map((s) => ({
        uid: s.userId,
        username: meta.players[s.userId]?.username ?? null,
        ratingBefore: meta.players[s.userId]?.rating ?? 1000,
        outcome: standings.winnerId === null ? "DRAW" : standings.winnerId === s.userId ? "WIN" : "LOSS",
        correct: s.correct,
        wrong: s.wrong,
        totalAttempts: s.totalAttempts,
        sumAnswerMs: s.sumAnswerMs,
        fastestAnswerMs: Number.isFinite(s.fastestAnswerMs) ? s.fastestAnswerMs : null,
        averageAnswerMs: s.averageAnswerMs,
      })),
    };
  }

  // ---------- frames ----------

  /** MATCH_FOUND + the player's current QUESTION. */
  private welcome(room: Room, uid: string): Outgoing[] {
    const meta = this.meta.get(room.id)!;
    const player = room.players[uid]!;
    const opponentId = Object.keys(meta.players).find((id) => id !== uid) ?? "";
    const opponent = meta.players[opponentId];
    const question = toClientQuestion(toPublicQuestion(this.questions.getQuestion(room.seed, player.qIndex)));
    const out: Outgoing[] = [
      {
        to: [uid],
        frame: frame("MATCH_FOUND", {
          gid: room.id,
          endAt: room.endAt,
          now: Date.now(),
          durationMs: meta.durationMs,
          you: { uid, rating: meta.players[uid]?.rating ?? 1000 },
          opponent: { uid: opponentId, username: opponent?.username ?? null, rating: opponent?.rating ?? 1000 },
        }),
      },
    ];
    out.push({ to: [uid], frame: frame("QUESTION", { gid: room.id, question }) });
    return out;
  }

  private stateFrame(room: Room): Outgoing {
    return {
      to: Object.keys(room.players),
      frame: frame("STATE", { gid: room.id, endAt: room.endAt, players: playerStates(room) }),
    };
  }

  private gameEndFrame(gid: string, uid: string, standings: Standings): Outgoing {
    const outcome = standings.winnerId === null ? "draw" : standings.winnerId === uid ? "win" : "loss";
    return {
      to: [uid],
      frame: frame("GAME_END", {
        gid,
        outcome,
        winnerId: standings.winnerId,
        scores: standings.ranking.map((s) => ({ uid: s.userId, correct: s.correct, wrong: s.wrong, connected: s.connected })),
      }),
    };
  }

  private error(uid: string, code: ErrorCode, gid: string): Outgoing {
    return { to: [uid], frame: frame("ERROR", { code, gid }) };
  }

  /** §3.7: the room as JSON, written in the same pipeline as the frames. */
  private snapshot(room: Room, ttlSeconds?: number) {
    const meta = this.meta.get(room.id);
    const ttl = ttlSeconds ?? Math.max(1, Math.ceil((room.endAt - Date.now()) / 1000)) + rtTtl.roomAfterEnd;
    return {
      key: rtKeys.room(room.id),
      value: JSON.stringify({ ...room, meta, owner: this.nodeId, savedAt: Date.now() }),
      ttlSeconds: ttl,
    };
  }

  /** For tests / health. */
  get liveRooms(): number {
    return this.rooms.getAllRooms("LIVE").filter((r) => this.meta.has(r.id)).length;
  }
}
