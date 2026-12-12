import { createHash } from "node:crypto";
import type { Redis } from "ioredis";
import { RedisManager } from "./client.ts";
import { gameServerKeys } from "./keys.ts";
import { liveNodeIds } from "./registry.ts";

const VIRTUAL_NODES = 128;

function hash32(value: string): number {
  return createHash("md5").update(value).digest().readUInt32BE(0);
}

/**
 * Consistent hash ring: `lookup(gameId)` names the game server that owns the game.
 * Every process building a ring from the same node list gets the same answer,
 * and adding/removing one node only moves ~1/N of the games.
 */
export class HashRing {
  private readonly points: { hash: number; nodeId: string }[] = [];
  readonly nodes: readonly string[];

  constructor(nodeIds: readonly string[]) {
    this.nodes = [...new Set(nodeIds)].sort();
    for (const nodeId of this.nodes) {
      for (let i = 0; i < VIRTUAL_NODES; i++) {
        this.points.push({ hash: hash32(`${nodeId}#${i}`), nodeId });
      }
    }
    this.points.sort((a, b) => a.hash - b.hash || a.nodeId.localeCompare(b.nodeId));
  }

  get size(): number {
    return this.nodes.length;
  }

  /** Owner of `key`, or null when the ring is empty. */
  lookup(key: string): string | null {
    if (this.points.length === 0) return null;
    const h = hash32(key);
    let lo = 0;
    let hi = this.points.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.points[mid]!.hash < h) lo = mid + 1;
      else hi = mid;
    }
    return this.points[lo % this.points.length]!.nodeId;
  }
}

export type GameServerRingOptions = {
  /** only count nodes passing this (tests use it to ignore a dev server on the same redis) */
  filter?: (nodeId: string) => boolean;
  /** called after the node list changed (spec 18: survivors look for rooms of nodes that left) */
  onChange?: (prev: readonly string[], next: readonly string[]) => void;
};

/**
 * Keeps a HashRing of the live game servers, rebuilt (every `intervalMs`)
 * only when the node list changed.
 */
export class GameServerRing {
  private ring = new HashRing([]);
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners: NonNullable<GameServerRingOptions["onChange"]>[] = [];

  constructor(
    private readonly redis: Redis = RedisManager.getInstance().client,
    private readonly intervalMs = 1000,
    private readonly opts: GameServerRingOptions = {},
  ) {
    if (opts.onChange) this.listeners.push(opts.onChange);
  }

  /** Adds a listener for node-list changes. */
  onChange(fn: NonNullable<GameServerRingOptions["onChange"]>): void {
    this.listeners.push(fn);
  }

  get nodes(): readonly string[] {
    return this.ring.nodes;
  }

  /** False for nodes the `filter` option leaves out. */
  accepts(nodeId: string): boolean {
    return this.opts.filter?.(nodeId) ?? true;
  }

  async start(): Promise<void> {
    await this.refresh();
    this.timer = setInterval(() => {
      this.refresh().catch((err) => console.error("[ring] refresh failed:", err.message));
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async refresh(): Promise<void> {
    let ids = await liveNodeIds(this.redis, gameServerKeys.nodes(), gameServerKeys.node);
    if (this.opts.filter) ids = ids.filter(this.opts.filter);
    if (ids.join(",") !== this.ring.nodes.join(",")) {
      console.log(`[ring] game servers: [${ids.join(", ")}]`);
      const prev = this.ring.nodes;
      this.ring = new HashRing(ids);
      for (const fn of this.listeners) {
        try {
          fn(prev, this.ring.nodes);
        } catch (err) {
          console.error("[ring] onChange listener failed:", err);
        }
      }
    }
  }

  get size(): number {
    return this.ring.size;
  }

  lookup(gameId: string): string | null {
    return this.ring.lookup(gameId);
  }
}
