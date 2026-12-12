import { createHash } from "node:crypto";
import type { Redis } from "ioredis";
import { gameServerKeys, rtKeys, rtTtl } from "./keys.ts";

/**
 * A Lua script run with EVALSHA, falling back to EVAL the first time
 * (or after a SCRIPT FLUSH / Redis restart).
 */
class LuaScript {
  private readonly sha: string;

  constructor(private readonly source: string) {
    this.sha = createHash("sha1").update(source).digest("hex");
  }

  async run(redis: Redis, keys: string[], args: (string | number)[]): Promise<unknown> {
    try {
      return await redis.evalsha(this.sha, keys.length, ...keys, ...args);
    } catch (err) {
      if (!(err instanceof Error) || !err.message.includes("NOSCRIPT")) throw err;
      return redis.eval(this.source, keys.length, ...keys, ...args);
    }
  }
}

// KEYS: state, pool, joined, name   ARGV: uid, rating, searchingTtl, now, username, nameTtl
// -> nil when the user was added, otherwise the state they are already in.
const SEARCH_JOIN = new LuaScript(`
local state = redis.call('GET', KEYS[1])
if state then return state end
redis.call('SET', KEYS[1], 'searching', 'EX', ARGV[3])
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[1])
redis.call('ZADD', KEYS[3], ARGV[4], ARGV[1])
redis.call('SET', KEYS[4], ARGV[5], 'EX', ARGV[6])
return false
`);

// KEYS: state, pool, joined   ARGV: uid   -> 1 cancelled, 0 not searching
const SEARCH_CANCEL = new LuaScript(`
if redis.call('GET', KEYS[1]) ~= 'searching' then return 0 end
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
redis.call('ZREM', KEYS[3], ARGV[1])
return 1
`);

// KEYS: stateA, stateB, pool, joined   ARGV: a, b, playingValue, playingTtl
// -> 1 claimed, 0 one of them is no longer searching
const CLAIM_PAIR = new LuaScript(`
if ARGV[1] == ARGV[2] then return 0 end
if redis.call('GET', KEYS[1]) ~= 'searching' or redis.call('GET', KEYS[2]) ~= 'searching' then return 0 end
redis.call('ZREM', KEYS[3], ARGV[1], ARGV[2])
redis.call('ZREM', KEYS[4], ARGV[1], ARGV[2])
redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[4])
redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[4])
return 1
`);

// Undo a claim whose CREATE_ROOM reached no game server: put both users back
// in the queue (keeping their place) if they are still in that game.
// KEYS: stateA, stateB, pool, joined
// ARGV: a, b, playingValue, searchingTtl, ratingA, ratingB, joinedA, joinedB
const RELEASE_PAIR = new LuaScript(`
local n = 0
for i = 1, 2 do
  if redis.call('GET', KEYS[i]) == ARGV[3] then
    redis.call('SET', KEYS[i], 'searching', 'EX', ARGV[4])
    redis.call('ZADD', KEYS[3], ARGV[4 + i], ARGV[i])
    redis.call('ZADD', KEYS[4], ARGV[6 + i], ARGV[i])
    n = n + 1
  end
end
return n
`);

// KEYS: key   ARGV: expected   -> 1 deleted, 0 key missing, -1 held by someone else
const DEL_IF_EQUALS = new LuaScript(`
local v = redis.call('GET', KEYS[1])
if not v then return 0 end
if v ~= ARGV[1] then return -1 end
redis.call('DEL', KEYS[1])
return 1
`);

// KEYS: key   ARGV: value, ttlSeconds   -> 1 set, 0 held by someone else
const SET_IF_FREE_OR_EQUALS = new LuaScript(`
local v = redis.call('GET', KEYS[1])
if v and v ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
return 1
`);

// KEYS: key   ARGV: expected, ttlSeconds   -> 1 extended, 0 missing or another value
const EXPIRE_IF_EQUALS = new LuaScript(`
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('EXPIRE', KEYS[1], ARGV[2])
return 1
`);

// KEYS: lock   ARGV: owner, ttlMs   -> 1 extended, 0 not the owner
const LOCK_EXTEND = new LuaScript(`
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 1
`);

// ---------- room ownership (spec 18) ----------
// lease = `{nodeId}:{epoch}` with a short PX; epoch key = highest epoch ever granted (the fence).

// KEYS: lease, epoch, index   ARGV: holder (`node:1`), leaseMs, gid, epochTtlSeconds
// -> 1 acquired with epoch 1, 0 the room already has an epoch (duplicate CREATE_ROOM)
const LEASE_CREATE = new LuaScript(`
if redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
redis.call('SET', KEYS[2], 1, 'EX', ARGV[4])
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
redis.call('SADD', KEYS[3], ARGV[3])
return 1
`);

// KEYS: lease, epoch, room, index   ARGV: nodeId, leaseMs, gid
// -> {1, epoch, snapshot} taken | {0, holder, pttl} lease still alive | {-1} no snapshot
const LEASE_TAKEOVER = new LuaScript(`
local holder = redis.call('GET', KEYS[1])
if holder then return {0, holder, redis.call('PTTL', KEYS[1])} end
local snap = redis.call('GET', KEYS[3])
if not snap then return {-1} end
local e = (tonumber(redis.call('GET', KEYS[2])) or 0) + 1
local ttl = redis.call('TTL', KEYS[3])
if ttl > 0 then redis.call('SET', KEYS[2], e, 'EX', ttl) else redis.call('SET', KEYS[2], e) end
redis.call('SET', KEYS[1], ARGV[1] .. ':' .. e, 'PX', ARGV[2])
redis.call('SADD', KEYS[4], ARGV[3])
return {1, e, snap}
`);

// KEYS: lease, epoch   ARGV: holder, epoch, leaseMs
// -> 1 renewed (or re-set: it lapsed but nobody took over), 0 ownership lost
const LEASE_RENEW = new LuaScript(`
local v = redis.call('GET', KEYS[1])
if v == ARGV[1] then
  redis.call('PEXPIRE', KEYS[1], ARGV[3])
  return 1
end
if not v and tonumber(redis.call('GET', KEYS[2])) == tonumber(ARGV[2]) then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[3])
  return 1
end
return 0
`);

// KEYS: lease, index   ARGV: holder, gid, dropFromIndex ('1' | '0')   -> 1 lease deleted, 0 not ours
const LEASE_RELEASE = new LuaScript(`
local n = 0
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('DEL', KEYS[1])
  n = 1
end
if ARGV[3] == '1' then redis.call('SREM', KEYS[2], ARGV[2]) end
return n
`);

// KEYS: epoch, room   ARGV: epoch, snapshot ('' = none), ttlSeconds, then channel, payload, channel, payload...
// -> 1 written + published, 0 refused (a newer owner holds a higher epoch; nothing written or sent)
const FENCED_FLUSH = new LuaScript(`
local stored = tonumber(redis.call('GET', KEYS[1])) or 0
if stored > tonumber(ARGV[1]) then return 0 end
if ARGV[2] ~= '' then
  redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
  redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3])
end
for i = 4, #ARGV, 2 do
  redis.call('PUBLISH', ARGV[i], ARGV[i + 1])
end
return 1
`);

export type TakeoverResult =
  | { status: "TAKEN"; epoch: number; snapshot: string }
  | { status: "HELD"; holder: string; pttlMs: number }
  | { status: "NO_SNAPSHOT" };

/** The lease value: `{nodeId}:{epoch}`. */
export function leaseHolder(nodeId: string, epoch: number): string {
  return `${nodeId}:${epoch}`;
}

/** `gs-1:3` -> { nodeId: "gs-1", epoch: 3 } (node ids may contain ':', the epoch never does). */
export function parseLeaseHolder(holder: string): { nodeId: string; epoch: number } {
  const i = holder.lastIndexOf(":");
  return { nodeId: holder.slice(0, i), epoch: Number(holder.slice(i + 1)) };
}

/** Room ownership scripts (spec 18). Every one is atomic. */
export const leaseScripts = {
  /** CREATE_ROOM: epoch 1, lease, index entry. False if the room already has an epoch. */
  async create(
    redis: Redis,
    p: { gid: string; nodeId: string; leaseMs: number; epochTtlSeconds: number },
  ): Promise<boolean> {
    const res = await LEASE_CREATE.run(
      redis,
      [rtKeys.roomLease(p.gid), rtKeys.roomEpoch(p.gid), gameServerKeys.rooms(p.nodeId)],
      [leaseHolder(p.nodeId, 1), p.leaseMs, p.gid, p.epochTtlSeconds],
    );
    return res === 1;
  },

  /** Takes a room whose lease has expired (epoch + 1) and returns its snapshot, atomically. */
  async takeover(redis: Redis, p: { gid: string; nodeId: string; leaseMs: number }): Promise<TakeoverResult> {
    const res = (await LEASE_TAKEOVER.run(
      redis,
      [rtKeys.roomLease(p.gid), rtKeys.roomEpoch(p.gid), rtKeys.room(p.gid), gameServerKeys.rooms(p.nodeId)],
      [p.nodeId, p.leaseMs, p.gid],
    )) as [number, ...unknown[]];
    if (res[0] === 1) return { status: "TAKEN", epoch: Number(res[1]), snapshot: String(res[2]) };
    if (res[0] === 0) return { status: "HELD", holder: String(res[1]), pttlMs: Math.max(0, Number(res[2])) };
    return { status: "NO_SNAPSHOT" };
  },

  /** Keeps the lease alive; false means another node owns the room now. */
  async renew(redis: Redis, p: { gid: string; nodeId: string; epoch: number; leaseMs: number }): Promise<boolean> {
    const res = await LEASE_RENEW.run(
      redis,
      [rtKeys.roomLease(p.gid), rtKeys.roomEpoch(p.gid)],
      [leaseHolder(p.nodeId, p.epoch), p.epoch, p.leaseMs],
    );
    return res === 1;
  },

  /** Deletes the lease if it is still ours; optionally drops the room from our index. */
  async release(
    redis: Redis,
    p: { gid: string; nodeId: string; epoch: number; dropFromIndex: boolean },
  ): Promise<boolean> {
    const res = await LEASE_RELEASE.run(
      redis,
      [rtKeys.roomLease(p.gid), gameServerKeys.rooms(p.nodeId)],
      [leaseHolder(p.nodeId, p.epoch), p.gid, p.dropFromIndex ? "1" : "0"],
    );
    return res === 1;
  },

  /**
   * Writes the snapshot and publishes the frames only if no newer owner exists
   * (stored epoch <= ours). With no snapshot and no frames it is a plain fence check.
   */
  async fencedFlush(
    redis: Redis,
    p: {
      gid: string;
      epoch: number;
      snapshot?: { value: string; ttlSeconds: number };
      publishes?: [channel: string, payload: string][];
    },
  ): Promise<boolean> {
    const args: (string | number)[] = [p.epoch, p.snapshot?.value ?? "", p.snapshot?.ttlSeconds ?? 0];
    for (const [channel, payload] of p.publishes ?? []) args.push(channel, payload);
    const res = await FENCED_FLUSH.run(redis, [rtKeys.roomEpoch(p.gid), rtKeys.room(p.gid)], args);
    return res === 1;
  },
};

export type SearchJoinResult = "JOINED" | "ALREADY_SEARCHING" | "ALREADY_IN_GAME";

/** Every multi-key state change from spec 13, each one atomic. */
export const rtScripts = {
  async searchJoin(
    redis: Redis,
    p: { userId: string; username: string; rating: number; now?: number },
  ): Promise<SearchJoinResult> {
    const state = await SEARCH_JOIN.run(
      redis,
      [rtKeys.userState(p.userId), rtKeys.pool(), rtKeys.joined(), rtKeys.userName(p.userId)],
      [p.userId, p.rating, rtTtl.searching, p.now ?? Date.now(), p.username, rtTtl.userName],
    );
    if (state === null) return "JOINED";
    return state === "searching" ? "ALREADY_SEARCHING" : "ALREADY_IN_GAME";
  },

  /** True if the user was searching and is now out of the queue. */
  async searchCancel(redis: Redis, userId: string): Promise<boolean> {
    const res = await SEARCH_CANCEL.run(
      redis,
      [rtKeys.userState(userId), rtKeys.pool(), rtKeys.joined()],
      [userId],
    );
    return res === 1;
  },

  /** True if both users were still searching and are now `playing:{gameId}`. */
  async claimPair(redis: Redis, a: string, b: string, gameId: string): Promise<boolean> {
    const res = await CLAIM_PAIR.run(
      redis,
      [rtKeys.userState(a), rtKeys.userState(b), rtKeys.pool(), rtKeys.joined()],
      [a, b, `playing:${gameId}`, rtTtl.playing],
    );
    return res === 1;
  },

  /** Puts a claimed pair back in the queue; returns how many were restored. */
  async releasePair(
    redis: Redis,
    gameId: string,
    a: { userId: string; rating: number; joinedAt: number },
    b: { userId: string; rating: number; joinedAt: number },
  ): Promise<number> {
    const res = await RELEASE_PAIR.run(
      redis,
      [rtKeys.userState(a.userId), rtKeys.userState(b.userId), rtKeys.pool(), rtKeys.joined()],
      [a.userId, b.userId, `playing:${gameId}`, rtTtl.searching, a.rating, b.rating, a.joinedAt, b.joinedAt],
    );
    return Number(res);
  },

  /** 1 deleted, 0 missing, -1 the key holds another value (left untouched). */
  async delIfEquals(redis: Redis, key: string, expected: string): Promise<1 | 0 | -1> {
    return Number(await DEL_IF_EQUALS.run(redis, [key], [expected])) as 1 | 0 | -1;
  },

  /** Sets `key` to `value` (with TTL) unless another value holds it; true if set. */
  async setIfFreeOrEquals(redis: Redis, key: string, value: string, ttlSeconds: number): Promise<boolean> {
    return (await SET_IF_FREE_OR_EQUALS.run(redis, [key], [value, ttlSeconds])) === 1;
  },

  /** Resets the TTL of `key` only while it still holds `expected`. */
  async expireIfEquals(redis: Redis, key: string, expected: string, ttlSeconds: number): Promise<boolean> {
    return (await EXPIRE_IF_EQUALS.run(redis, [key], [expected, ttlSeconds])) === 1;
  },

  /** True if `owner` still holds the lock and its TTL was reset. */
  async extendLock(redis: Redis, key: string, owner: string, ttlMs: number): Promise<boolean> {
    return (await LOCK_EXTEND.run(redis, [key], [owner, ttlMs])) === 1;
  },
};

/** `playing:{gid}` -> gid; anything else -> null. */
export function gameIdFromState(state: string | null | undefined): string | null {
  return state?.startsWith("playing:") ? state.slice("playing:".length) : null;
}
