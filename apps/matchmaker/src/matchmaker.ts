import { randomInt, randomUUID } from "node:crypto";
import { MAX_SEED } from "@repo/game-core";
import { RateCounter, RedisManager, rtChannels, rtKeys, rtScripts } from "@repo/redis";
import { message, type GameServerMessage, type RoomPlayer } from "@repo/validators";
import type { Redis } from "ioredis";
import { findPairs, type QueueEntry } from "./matcher.ts";
import { WaitStats } from "./metrics.ts";

/** Names the game server that owns a game id (the hash ring of live game servers). */
export type GameRouter = { lookup(gameId: string): string | null; readonly size: number };

export type MatchmakerOptions = {
  router: GameRouter;
  redis?: Redis;
  durationMs?: number;
  stats?: WaitStats;
};

export type TickResult = {
  ghosts: string[];
  matched: { gid: string; owner: string; players: [string, string] }[];
};

/** One matchmaking pass (spec 13 §2.2–2.6). Only the leader should call `tick()`. */
export class Matchmaker {
  readonly stats: WaitStats;
  /** pairs that reached a game server, for metrics */
  readonly matches = new RateCounter();
  private readonly redis: Redis;
  private readonly router: GameRouter;
  private readonly durationMs: number;

  constructor(opts: MatchmakerOptions) {
    this.redis = opts.redis ?? RedisManager.getInstance().client;
    this.router = opts.router;
    this.durationMs = opts.durationMs ?? 60_000;
    this.stats = opts.stats ?? new WaitStats();
  }

  async tick(now = Date.now()): Promise<TickResult> {
    const result: TickResult = { ghosts: [], matched: [] };

    // Everyone waiting, oldest first.
    const raw = await this.redis.zrange(rtKeys.joined(), 0, -1, "WITHSCORES");
    if (raw.length === 0) return result;
    const joined: { userId: string; joinedAt: number }[] = [];
    for (let i = 0; i < raw.length; i += 2) joined.push({ userId: raw[i]!, joinedAt: Number(raw[i + 1]) });

    const uids = joined.map((j) => j.userId);
    const [ratings, states] = await Promise.all([
      this.redis.zmscore(rtKeys.pool(), ...uids),
      this.redis.mget(uids.map(rtKeys.userState)),
    ]);

    // Ghost cleanup (§2.5): no `searching` state (expired / gateway crashed) or no rating.
    const live: QueueEntry[] = [];
    joined.forEach((j, i) => {
      const rating = ratings[i];
      if (states[i] !== "searching" || rating === null || rating === undefined) result.ghosts.push(j.userId);
      else live.push({ ...j, rating: Number(rating) });
    });
    if (result.ghosts.length > 0) {
      await this.redis
        .multi()
        .zrem(rtKeys.pool(), ...result.ghosts)
        .zrem(rtKeys.joined(), ...result.ghosts)
        .exec();
    }

    const pairs = findPairs(live, now);
    if (pairs.length === 0) return result;
    if (this.router.size === 0) {
      console.warn(`[matchmaker] ${pairs.length} pair(s) ready but no game server is alive`);
      return result;
    }

    for (const [a, b] of pairs) {
      const gid = randomUUID();
      // claim_pair.lua re-checks both are still searching (someone may have cancelled).
      if (!(await rtScripts.claimPair(this.redis, a.userId, b.userId, gid))) continue;
      const owner = await this.createRoom(gid, a, b);
      if (!owner) continue;
      this.stats.record(now - a.joinedAt);
      this.stats.record(now - b.joinedAt);
      this.matches.add();
      result.matched.push({ gid, owner, players: [a.userId, b.userId] });
    }
    return result;
  }

  /** §2.4: CREATE_ROOM to the owning game server; undoes the claim if nobody received it. */
  private async createRoom(gid: string, a: QueueEntry, b: QueueEntry): Promise<string | null> {
    const owner = this.router.lookup(gid);
    const [nameA, nameB] = await this.redis.mget(rtKeys.userName(a.userId), rtKeys.userName(b.userId));
    const players: RoomPlayer[] = [
      { uid: a.userId, rating: a.rating, ...(nameA ? { username: nameA } : {}) },
      { uid: b.userId, rating: b.rating, ...(nameB ? { username: nameB } : {}) },
    ];
    const receivers = owner
      ? await this.redis.publish(
          rtChannels.gameServer(owner),
          message<GameServerMessage>("CREATE_ROOM", {
            gid,
            // Random, not gameIdToSeed(gid): clients know the gid and the generator,
            // so a gid-derived seed would let them compute every answer.
            seed: randomInt(1, MAX_SEED),
            durationMs: this.durationMs,
            players,
          }),
        )
      : 0;
    if (owner && receivers > 0) return owner;

    console.warn(`[matchmaker] game server ${owner} did not receive ${gid}; re-queueing both players`);
    await rtScripts.releasePair(this.redis, gid, a, b);
    return null;
  }
}
