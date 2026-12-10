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

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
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
 * Sum of a numeric field (e.g. `connections`) over the live node records of one kind.
 * Nodes in `exclude` are skipped (a node adds its own live value instead of its last beat).
 */
export async function sumNodeField(
  redis: Redis,
  setKey: string,
  nodeKey: (id: string) => string,
  field: string,
  exclude: string[] = [],
): Promise<number> {
  const ids = (await redis.smembers(setKey)).filter((id) => !exclude.includes(id));
  if (ids.length === 0) return 0;
  const records = await redis.mget(ids.map(nodeKey));
  let sum = 0;
  for (const raw of records) {
    if (!raw) continue;
    try {
      const value = Number(JSON.parse(raw)[field]);
      if (Number.isFinite(value)) sum += value;
    } catch {}
  }
  return sum;
}
