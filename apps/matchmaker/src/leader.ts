import { RedisManager, rtKeys, rtScripts, rtTtl } from "@repo/redis";
import type { Redis } from "ioredis";

/**
 * `lock:matchmaker` leader election (spec 13 §2.1). Call `step()` every second.
 * Only the holder runs the tick; if it dies, another instance takes over once
 * the lock expires (≤ ttlMs).
 */
export class LeaderLock {
  /** Until when (ms) we are sure to hold the lock, judged from our last successful call. */
  private validUntil = 0;

  constructor(
    private readonly nodeId: string,
    private readonly redis: Redis = RedisManager.getInstance().client,
    private readonly ttlMs = rtTtl.matchmakerLockMs,
    private readonly key = rtKeys.matchmakerLock(),
  ) {}

  get isLeader(): boolean {
    // Small margin so we stop ticking before another node can acquire the lock.
    return Date.now() < this.validUntil - 250;
  }

  async step(): Promise<boolean> {
    const startedAt = Date.now();
    const wasLeader = this.isLeader;
    try {
      const ok = wasLeader
        ? await rtScripts.extendLock(this.redis, this.key, this.nodeId, this.ttlMs)
        : (await this.redis.set(this.key, this.nodeId, "PX", this.ttlMs, "NX")) === "OK" ||
          // We may still hold it (e.g. a slow call made us doubt): try to extend.
          (await rtScripts.extendLock(this.redis, this.key, this.nodeId, this.ttlMs));
      this.validUntil = ok ? startedAt + this.ttlMs : 0;
    } catch (err) {
      this.validUntil = 0;
      console.error(`[matchmaker] lock step failed:`, (err as Error).message);
    }
    if (this.isLeader !== wasLeader) {
      console.log(`[matchmaker] ${this.nodeId} ${this.isLeader ? "is now the leader" : "lost leadership"}`);
    }
    return this.isLeader;
  }

  /** Releases the lock if we hold it (graceful shutdown), so a standby takes over at once. */
  async release(): Promise<void> {
    this.validUntil = 0;
    await rtScripts.delIfEquals(this.redis, this.key, this.nodeId);
  }
}
