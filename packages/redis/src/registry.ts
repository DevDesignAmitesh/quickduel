import type { Redis } from "ioredis";
import { RedisManager } from "./client.ts";

export type HeartbeatOptions = {
  /** `gateway:node:{id}` / `gameserver:node:{id}` */
  key: string;
  /** set of every registered node id of this kind */
  setKey: string;
  nodeId: string;
  ttlSeconds: number;
  intervalMs: number;
  /** extra fields for the node record, read on every beat */
  record?: () => Record<string, unknown>;
  redis?: Redis;
};

/**
 * Keeps `key` alive while the process runs. Others treat the node as dead
 * once the key expires (the process crashed or stopped beating).
 */
export class Heartbeat {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly startedAt = Date.now();
  private readonly redis: Redis;

  constructor(private readonly opts: HeartbeatOptions) {
    this.redis = opts.redis ?? RedisManager.getInstance().client;
  }

  async start(): Promise<void> {
    await this.beat();
    this.timer = setInterval(() => {
      this.beat().catch((err) => console.error(`[${this.opts.nodeId}] heartbeat failed:`, err.message));
    }, this.opts.intervalMs);
  }

  /** Stops beating but leaves the key to expire, as a crash would (tests). */
  halt(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Clean stop: deregisters at once, so others see the node gone without waiting for the TTL. */
  async stop(): Promise<void> {
    this.halt();
    await this.redis.multi().del(this.opts.key).srem(this.opts.setKey, this.opts.nodeId).exec();
  }

  private async beat(): Promise<void> {
    const record = {
      nodeId: this.opts.nodeId,
      pid: process.pid,
      startedAt: this.startedAt,
      lastSeen: Date.now(),
      ...this.opts.record?.(),
    };
    await this.redis
      .multi()
      .set(this.opts.key, JSON.stringify(record), "EX", this.opts.ttlSeconds)
      .sadd(this.opts.setKey, this.opts.nodeId)
      .exec();
  }
}

/** Ids in `setKey` whose node key still exists, sorted. */
export async function liveNodeIds(
  redis: Redis,
  setKey: string,
  nodeKey: (id: string) => string,
): Promise<string[]> {
  const ids = await redis.smembers(setKey);
  if (ids.length === 0) return [];
  const records = await redis.mget(ids.map(nodeKey));
  return ids.filter((_, i) => records[i] !== null).sort();
}

/**
 * Parsed records of the live nodes of one kind, skipping nodes in `exclude`
 * (a node uses its own live values instead of its last beat).
 */
export async function nodeRecords(
  redis: Redis,
  setKey: string,
  nodeKey: (id: string) => string,
  exclude: string[] = [],
): Promise<Record<string, unknown>[]> {
  const ids = (await redis.smembers(setKey)).filter((id) => !exclude.includes(id));
  if (ids.length === 0) return [];
  const out: Record<string, unknown>[] = [];
  for (const raw of await redis.mget(ids.map(nodeKey))) {
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw));
    } catch {}
  }
  return out;
}

/** Sum of a numeric field (e.g. `connections`) over the live node records of one kind. */
export async function sumNodeField(
  redis: Redis,
  setKey: string,
  nodeKey: (id: string) => string,
  field: string,
  exclude: string[] = [],
): Promise<number> {
  let sum = 0;
  for (const record of await nodeRecords(redis, setKey, nodeKey, exclude)) {
    const value = Number(record[field]);
    if (Number.isFinite(value)) sum += value;
  }
  return sum;
}
