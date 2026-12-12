import {
  PlayerManager,
  QuestionManager,
  RoomManager,
  toPublicQuestion,
  type PublicQuestion,
  type Room,
  type Standings,
} from "@repo/game-core";
import {
  gameServerKeys,
  leaseScripts,
  parseLeaseHolder,
  RateCounter,
  RedisManager,
  rtChannels,
  rtKeys,
  rtScripts,
  rtTtl,
  type TakeoverResult,
} from "@repo/redis";
import {
  frame,
  gameServerMessageSchema,
  MAX_FORWARD_HOPS,
  message,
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
type RoomMessage = Exclude<GameServerMessage, { t: "CREATE_ROOM" }>;

type RoomMeta = {
  players: Record<string, { rating: number; username: string | null }>;
  durationMs: number;
  startedAt: number;
  /** last time the players' `playing:{gid}` TTL was re-armed */
  refreshedAt: number;
};

type Finished = { standings: Standings; endedAt: number; deleteAt: number };

/** What `room:{gid}` holds: the game-core room plus what a new owner needs to carry on. */
type SavedRoom = Room & {
  meta?: RoomMeta;
  owner: string;
  epoch: number;
  savedAt: number;
  finished?: { standings: Standings; endedAt: number };
};

/** The live game servers, as a consistent-hash ring (`GameServerRing` in production). */
export type OwnerRing = {
  readonly nodes: readonly string[];
  lookup(gameId: string): string | null;
  onChange(fn: (prev: readonly string[], next: readonly string[]) => void): void;
  /** false for nodes the ring ignores (tests); default: every node counts */
  accepts?(nodeId: string): boolean;
  start(): Promise<void>;
  stop(): void;
};

export type GameServerOptions = {
  nodeId: string;
  persist: PersistQueue;
  redis?: Redis;
  tickMs?: number;
  /** how long an ended room stays (memory + snapshot) for reconnects / the result page */
  keepEndedMs?: number;
  /** without a ring, the server never looks for dead nodes' rooms (it still forwards and takes over on demand) */
  ring?: OwnerRing;
  /** default: the process-wide singletons; tests give each server its own */
  rooms?: RoomManager;
  players?: PlayerManager;
  leaseMs?: number;
  leaseRenewMs?: number;
};

/** A message for a room held elsewhere is retried this many times while the old owner's lease runs out. */
const MAX_RETRIES = 3;
/** A dead node's room is retried this many times (each after the lease's remaining TTL). */
const MAX_ADOPT_RETRIES = 5;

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
 *
 * Crash takeover (spec 18): every room has a lease (`room:{gid}:lease` = `{node}:{epoch}`)
 * that its owner renews. Snapshot writes are fenced by the epoch, so a server that lost
 * the room can't overwrite the new owner. When a node leaves the ring, survivors take over
 * its rooms (listed in `gameserver:{node}:rooms`) once their leases expire.
 */
export class GameServer {
  readonly nodeId: string;
  private readonly redis: Redis;
  private readonly persist: PersistQueue;
  private readonly rooms: RoomManager;
  private readonly players: PlayerManager;
  private readonly questions = QuestionManager.getInstance();
  private readonly ring: OwnerRing | null;
  private readonly meta = new Map<string, RoomMeta>();
  private readonly finished = new Map<string, Finished>();
  /** epoch this node holds each of its rooms at */
  private readonly epochs = new Map<string, number>();
  private readonly chains = new Map<string, Promise<void>>();
  /** nodes that left the ring and may still own rooms */
  private readonly deadNodes = new Set<string>();
  /** rooms with a takeover attempt already scheduled */
  private readonly adopting = new Set<string>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  /** answers accepted (scored), for metrics */
  readonly answersHandled = new RateCounter();
  private readonly tickMs: number;
  private readonly keepEndedMs: number;
  private readonly leaseMs: number;
  private readonly leaseRenewMs: number;
  private subscriber: Redis | null = null;
  private ticker: ReturnType<typeof setTimeout> | null = null;
  private renewer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(opts: GameServerOptions) {
    this.nodeId = opts.nodeId;
    this.persist = opts.persist;
    this.redis = opts.redis ?? RedisManager.getInstance().client;
    this.rooms = opts.rooms ?? RoomManager.getInstance();
    this.players = opts.players ?? PlayerManager.getInstance();
    this.ring = opts.ring ?? null;
    this.tickMs = opts.tickMs ?? 250;
    this.keepEndedMs = opts.keepEndedMs ?? rtTtl.roomAfterEnd * 1000;
    this.leaseMs = opts.leaseMs ?? rtTtl.leaseMs;
    this.leaseRenewMs = opts.leaseRenewMs ?? rtTtl.leaseRenewMs;
    this.ring?.onChange((prev, next) => this.onRingChange(prev, next));
  }

  // ---------- lifecycle ----------

  async start(): Promise<void> {
    this.stopped = false;
    this.subscriber = this.redis.duplicate();
    this.subscriber.on("error", (err) => console.error("[game-server] subscriber:", err.message));
    this.subscriber.on("message", (_channel: string, raw: string) => this.onBusMessage(raw));
    await this.subscriber.subscribe(rtChannels.gameServer(this.nodeId));
    this.scheduleTick();
    this.startRenewing();
    if (this.ring) {
      await this.ring.start();
      await this.findOrphans();
    }
  }

  /**
   * Stops handling anything. Leases are NOT released: to other servers this looks like a
   * crash (they take over once the leases expire). Use `releaseAll()` first for a clean exit.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.ticker) clearTimeout(this.ticker);
    this.stopRenewing();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.ring?.stop();
    this.subscriber?.disconnect();
    this.subscriber = null;
    await Promise.allSettled([...this.chains.values()]);
  }

  /**
   * Clean shutdown, step 1 (spec 18 §7): stop renewing and give every live room's lease
   * back, keeping the index entries so survivors find the rooms and take them at once.
   * Keep serving until they have: writes stay fenced, and misses get forwarded.
   */
  async releaseAll(): Promise<void> {
    this.stopRenewing();
    await Promise.all(
      this.liveEpochs().map(([gid, epoch]) =>
        leaseScripts.release(this.redis, { gid, nodeId: this.nodeId, epoch, dropFromIndex: false }),
      ),
    );
  }

  private scheduleTick() {
    if (this.stopped) return;
    this.ticker = setTimeout(async () => {
      await this.tick().catch((err) => console.error("[game-server] tick failed:", err));
      this.scheduleTick();
    }, this.tickMs);
  }

  private startRenewing() {
    this.stopRenewing();
    this.renewer = setInterval(() => {
      this.renewLeases().catch((err) => console.error("[game-server] lease renewal failed:", err.message));
      if (this.deadNodes.size > 0) {
        this.sweep().catch((err) => console.error("[game-server] sweep failed:", err.message));
      }
    }, this.leaseRenewMs);
  }

  private stopRenewing() {
    if (this.renewer) clearInterval(this.renewer);
    this.renewer = null;
  }

  private later(ms: number, fn: () => void) {
    if (this.stopped) return;
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.stopped) fn();
    }, ms);
    this.timers.add(t);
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
  handle(msg: GameServerMessage, attempt = 0): Promise<void> {
    return this.serial(msg.d.gid, msg.t, async () => {
      if (msg.t === "CREATE_ROOM") return this.createRoom(msg.d);
      if (!this.rooms.getRoom(msg.d.gid)) {
        // Not ours (yet): take it over if its lease expired, else pass it on (spec 18 §5).
        const claim = await this.claim(msg.d.gid);
        if (claim.status !== "OWNED") return this.routeElsewhere(msg, claim, attempt);
      }
      switch (msg.t) {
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
    const epochTtlSeconds = Math.ceil(durationMs / 1000) + rtTtl.roomAfterEnd;
    if (!(await leaseScripts.create(this.redis, { gid, nodeId: this.nodeId, leaseMs: this.leaseMs, epochTtlSeconds }))) {
      console.warn(`[game-server] room ${gid} already exists elsewhere; ignoring CREATE_ROOM`);
      return;
    }
    this.epochs.set(gid, 1);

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
    await this.write(room, out);
  }

  /** §3.4 */
  private async answer({ uid, gid, qid, answer, rxTs }: Msg<"ANSWER">): Promise<void> {
    const room = this.rooms.getRoom(gid);
    if (!room) return void (await flush(this.redis, [this.error(uid, "GAME_NOT_FOUND", gid)]));
    const player = room.players[uid];
    if (!player) return void (await flush(this.redis, [this.error(uid, "NOT_IN_GAME", gid)]));
    if (qid !== String(player.qIndex)) return; // stale or duplicate

    const res = this.players.submitAnswer(gid, uid, answer, Date.now());
    if (!res.ok) {
      const code: ErrorCode =
        res.reason === "TOO_FAST" || res.reason === "GAME_ENDED"
          ? res.reason
          : res.reason === "NOT_IN_ROOM"
            ? "NOT_IN_GAME"
            : "GAME_NOT_FOUND";
      return void (await flush(this.redis, [this.error(uid, code, gid)]));
    }

    this.answersHandled.add();
    // rxTs rides back on the reply so the gateway can measure the answer round trip.
    const out: Outgoing[] = [{ to: [uid], frame: frame("ANSWER_RESULT", { gid, qid, ok: res.correct }), rxTs }];
    if (res.correct) out.push({ to: [uid], frame: frame("QUESTION", { gid, question: toClientQuestion(res.next) }) });
    out.push(this.stateFrame(room));
    await this.write(room, out);
  }

  /** §3.5: reconnect. */
  private async resume({ uid, gid }: Msg<"RESUME">): Promise<void> {
    const room = this.rooms.getRoom(gid);
    if (!room) return void (await flush(this.redis, [this.error(uid, "GAME_NOT_FOUND", gid)]));

    const finished = this.finished.get(gid);
    if (finished) return void (await flush(this.redis, [this.gameEndFrame(gid, uid, finished.standings)]));

    const joined = this.players.join(gid, uid, Date.now());
    if (!joined.ok) {
      // GAME_ENDED: time ran out but the ticker hasn't finished it yet; GAME_END follows shortly.
      if (joined.reason === "GAME_ENDED") return;
      const code = joined.reason === "ROOM_FULL" ? "NOT_IN_GAME" : "GAME_NOT_FOUND";
      return void (await flush(this.redis, [this.error(uid, code, gid)]));
    }
    await this.write(room, [...this.welcome(room, uid), this.stateFrame(room)]);
  }

  /** §3.5: disconnect. The game keeps running on the timer. */
  private async leave({ uid, gid }: Msg<"LEAVE">): Promise<void> {
    const room = this.rooms.getRoom(gid);
    if (!room || this.finished.has(gid)) return;
    if (!this.players.leave(gid, uid)) return;
    await this.write(room, [this.stateFrame(room)]);
  }

  // ---------- ownership (spec 18) ----------

  /**
   * Makes sure this node holds `gid`: takes it over if its lease expired (epoch + 1,
   * snapshot loaded atomically). Call inside the room's serial chain.
   */
  private async claim(gid: string): Promise<{ status: "OWNED" } | Exclude<TakeoverResult, { status: "TAKEN" }>> {
    if (this.rooms.getRoom(gid)) return { status: "OWNED" };
    const res = await leaseScripts.takeover(this.redis, { gid, nodeId: this.nodeId, leaseMs: this.leaseMs });
    if (res.status !== "TAKEN") return res;
    try {
      await this.restore(gid, res.epoch, res.snapshot);
    } catch (err) {
      // Unreadable snapshot: give the lease back rather than hold a room we can't run.
      await leaseScripts.release(this.redis, { gid, nodeId: this.nodeId, epoch: res.epoch, dropFromIndex: true });
      this.drop(gid);
      throw err;
    }
    return { status: "OWNED" };
  }

  /** Rebuilds a room from its snapshot after winning the lease, and tells both players where they are. */
  private async restore(gid: string, epoch: number, raw: string): Promise<void> {
    const saved = JSON.parse(raw) as SavedRoom;
    const now = Date.now();
    if (saved.owner && saved.owner !== this.nodeId) {
      await this.redis.srem(gameServerKeys.rooms(saved.owner), gid);
    }

    const room = this.rooms.restoreRoom({
      id: saved.id,
      seed: saved.seed,
      endAt: saved.endAt,
      status: saved.status,
      players: saved.players,
    });
    this.epochs.set(gid, epoch);
    this.meta.set(gid, {
      players:
        saved.meta?.players ??
        Object.fromEntries(Object.keys(room.players).map((uid) => [uid, { rating: 1000, username: null }])),
      durationMs: saved.meta?.durationMs ?? 0,
      startedAt: saved.meta?.startedAt ?? saved.savedAt,
      refreshedAt: now,
    });

    if (saved.finished) {
      // It ended (and was queued for persistence) before the old owner died: just keep it for reconnects.
      room.status = "ENDED";
      this.finished.set(gid, { ...saved.finished, deleteAt: now + this.keepEndedMs });
      await leaseScripts.release(this.redis, { gid, nodeId: this.nodeId, epoch, dropFromIndex: true });
      console.log(`[game-server] took over ended room ${gid} from ${saved.owner} (epoch ${epoch})`);
      return;
    }

    console.log(`[game-server] took over room ${gid} from ${saved.owner} (epoch ${epoch})`);
    if (room.status === "ENDED" || now >= room.endAt) {
      // Time ran out during the outage: finish now, on the original end time (§6).
      return this.finish(gid, Math.min(now, room.endAt));
    }

    // The stall shouldn't count against anyone's answer time.
    for (const p of Object.values(room.players)) p.qStartedAt = now;
    const out = Object.keys(room.players).flatMap((uid) => this.welcome(room, uid));
    out.push(this.stateFrame(room));
    await this.write(room, out);
  }

  /**
   * A message for a room this node doesn't hold. Lease alive on another node: forward it
   * there (the healthy owner keeps the room). Nobody received it (the holder is dead) or
   * the holder is an earlier run of this node: retry once the lease should have expired.
   */
  private async routeElsewhere(
    msg: RoomMessage,
    res: Exclude<TakeoverResult, { status: "TAKEN" }>,
    attempt: number,
  ): Promise<void> {
    const { gid, uid } = msg.d;
    if (res.status === "NO_SNAPSHOT") {
      if (msg.t !== "LEAVE") await flush(this.redis, [this.error(uid, "GAME_NOT_FOUND", gid)]);
      return;
    }

    const holder = parseLeaseHolder(res.holder);
    const hop = msg.d.hop ?? 0;
    if (holder.nodeId !== this.nodeId && hop < MAX_FORWARD_HOPS) {
      const forwarded = message<GameServerMessage>(msg.t, { ...msg.d, hop: hop + 1 } as never);
      if ((await this.redis.publish(rtChannels.gameServer(holder.nodeId), forwarded)) > 0) return;
    }

    if (attempt < MAX_RETRIES) {
      this.later(res.pttlMs + 50, () => void this.handle(msg, attempt + 1));
      return;
    }
    console.warn(`[game-server] gave up on ${msg.t} for ${gid}: still held by ${res.holder}`);
    if (msg.t === "RESUME") await flush(this.redis, [this.error(uid, "GAME_NOT_FOUND", gid)]);
  }

  /** Every 1.5 s: keep our live rooms' leases alive; a room whose lease another node now holds is dropped. */
  private async renewLeases(): Promise<void> {
    await Promise.all(
      this.liveEpochs().map(async ([gid, epoch]) => {
        const ok = await leaseScripts.renew(this.redis, { gid, nodeId: this.nodeId, epoch, leaseMs: this.leaseMs });
        if (ok) return;
        await this.serial(gid, "lease lost", async () => {
          if (this.epochs.get(gid) === epoch) this.drop(gid, "lease taken by another node");
        });
      }),
    );
  }

  /** Rooms this node holds a lease for: not finished (finish gives the lease back). */
  private liveEpochs(): [string, number][] {
    return [...this.epochs].filter(([gid]) => !this.finished.has(gid) && this.rooms.getRoom(gid) !== null);
  }

  /** Forgets a room this node no longer owns. */
  private drop(gid: string, why?: string) {
    if (why) console.warn(`[game-server] dropping room ${gid}: ${why}`);
    this.rooms.deleteRoom(gid);
    this.meta.delete(gid);
    this.finished.delete(gid);
    this.epochs.delete(gid);
  }

  private onRingChange(prev: readonly string[], next: readonly string[]) {
    for (const id of prev) if (!next.includes(id) && id !== this.nodeId) this.deadNodes.add(id);
    for (const id of next) this.deadNodes.delete(id);
    if (this.deadNodes.size > 0) this.sweep().catch((err) => console.error("[game-server] sweep failed:", err.message));
  }

  /**
   * On start: nodes that crashed before we were watching (still registered, no heartbeat),
   * and our own index (rooms of an earlier run of this node id).
   */
  private async findOrphans(): Promise<void> {
    const ring = this.ring!;
    for (const id of await this.redis.smembers(gameServerKeys.nodes())) {
      if (id !== this.nodeId && !ring.nodes.includes(id) && (ring.accepts?.(id) ?? true)) this.deadNodes.add(id);
    }
    for (const gid of await this.redis.smembers(gameServerKeys.rooms(this.nodeId))) {
      if (!this.rooms.getRoom(gid)) void this.adopt(gid, this.nodeId);
    }
    await this.sweep();
  }

  /** For each dead node's room that the ring now gives to this node: take it over. */
  private async sweep(): Promise<void> {
    if (!this.ring || this.stopped) return;
    for (const node of [...this.deadNodes]) {
      const gids = await this.redis.smembers(gameServerKeys.rooms(node));
      if (gids.length === 0) {
        this.deadNodes.delete(node);
        continue;
      }
      for (const gid of gids) {
        if (this.ring.lookup(gid) === this.nodeId) void this.adopt(gid, node);
      }
    }
  }

  /** Takes over one room of `fromNode`, retrying after the old lease's remaining TTL. */
  private adopt(gid: string, fromNode: string, attempt = 0): Promise<void> {
    if (this.adopting.has(gid) && attempt === 0) return Promise.resolve();
    this.adopting.add(gid);
    return this.serial(gid, "takeover", async () => {
      let retry = false;
      try {
        if (this.stopped || this.rooms.getRoom(gid)) return;
        const res = await this.claim(gid);
        if (res.status === "NO_SNAPSHOT") {
          await this.redis.srem(gameServerKeys.rooms(fromNode), gid); // expired long ago; forget it
        } else if (res.status === "HELD") {
          const holder = parseLeaseHolder(res.holder).nodeId;
          const holderAlive = holder !== fromNode && (this.ring?.nodes.includes(holder) ?? false);
          if (!holderAlive && attempt < MAX_ADOPT_RETRIES) {
            retry = true;
            this.later(res.pttlMs + 50, () => void this.adopt(gid, fromNode, attempt + 1));
          }
        }
      } finally {
        if (!retry) this.adopting.delete(gid);
      }
    });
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
          this.epochs.delete(room.id);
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
    if (!room || !meta) return;
    const epoch = this.epochs.get(gid) ?? 0;

    // A server that lost the room must not queue its stale scores (spec 18 §3).
    if (!(await leaseScripts.fencedFlush(this.redis, { gid, epoch }))) {
      this.drop(gid, "a newer owner exists");
      return;
    }
    const standings = this.rooms.endRoom(gid)!;

    // Queue first: if Redis hiccups, the next tick retries and nobody saw GAME_END yet.
    // jobId = gid, so a second finish (after a takeover) never saves the game twice.
    await this.persist.add(this.persistJob(room, meta, standings, now));
    this.finished.set(gid, { standings, endedAt: now, deleteAt: now + this.keepEndedMs });

    const out = Object.keys(room.players).map((uid) => this.gameEndFrame(gid, uid, standings));
    console.log(`[game-server] room ${gid} ended: ${standings.winnerId ? `winner ${standings.winnerId}` : "draw"}`);
    if (await this.write(room, out, Math.ceil(this.keepEndedMs / 1000))) {
      // Over: nobody needs to take it over any more.
      await leaseScripts.release(this.redis, { gid, nodeId: this.nodeId, epoch, dropFromIndex: true });
    }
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

  /**
   * Snapshot + frames through the epoch fence (spec 18 §3). Refused means another node
   * took the room over: nothing was written or sent, and the room is dropped here.
   */
  private async write(room: Room, out: Outgoing[], ttlSeconds?: number): Promise<boolean> {
    const epoch = this.epochs.get(room.id) ?? 0;
    const ok = await flush(this.redis, out, this.snapshot(room, ttlSeconds), { gid: room.id, epoch });
    if (!ok) this.drop(room.id, "a newer owner exists");
    return ok;
  }

  /** §3.7: the room as JSON, plus what a new owner needs (meta, epoch, the result once finished). */
  private snapshot(room: Room, ttlSeconds?: number) {
    const ttl = ttlSeconds ?? Math.max(1, Math.ceil((room.endAt - Date.now()) / 1000)) + rtTtl.roomAfterEnd;
    const finished = this.finished.get(room.id);
    const saved: SavedRoom = {
      ...room,
      meta: this.meta.get(room.id),
      owner: this.nodeId,
      epoch: this.epochs.get(room.id) ?? 0,
      savedAt: Date.now(),
      ...(finished ? { finished: { standings: finished.standings, endedAt: finished.endedAt } } : {}),
    };
    return { key: rtKeys.room(room.id), value: JSON.stringify(saved), ttlSeconds: ttl };
  }

  /** For tests / health. */
  get liveRooms(): number {
    return this.rooms.getAllRooms("LIVE").filter((r) => this.meta.has(r.id)).length;
  }

  /** This node's numbers for `metrics:{nodeId}`. */
  metrics(): { activeDuels: number; answersPerSec: number; answersTotal: number } {
    return {
      activeDuels: this.liveRooms,
      answersPerSec: this.answersHandled.perSecond(),
      answersTotal: this.answersHandled.total,
    };
  }

  /** True while this node runs the room (tests). */
  holds(gid: string): boolean {
    return this.meta.has(gid) && this.rooms.getRoom(gid) !== null;
  }

  /** The epoch this node holds the room at, if any (tests). */
  epochOf(gid: string): number | undefined {
    return this.epochs.get(gid);
  }
}
