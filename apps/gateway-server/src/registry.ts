import { gatewayKeys, gatewayTtl, RedisManager } from "@repo/redis";

/**
 * Registers this gateway node in Redis and keeps it alive with heartbeats.
 * Other services treat a node as available while `gateway:node:<id>` exists;
 * if the process dies without deregistering, the key expires after `gatewayTtl.node`.
 */
export class NodeRegistry {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly startedAt = Date.now();

  constructor(
    private readonly nodeId: string,
    private readonly port: number,
    private readonly connections: () => number,
    private readonly redis = RedisManager.getInstance().client,
  ) {}

  async register(): Promise<void> {
    await this.heartbeat();
    this.timer = setInterval(() => {
      this.heartbeat().catch((err) => console.error("[gateway] heartbeat failed:", err.message));
    }, gatewayTtl.heartbeat * 1000);
  }

  async deregister(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.redis
      .multi()
      .del(gatewayKeys.node(this.nodeId))
      .srem(gatewayKeys.nodes(), this.nodeId)
      .exec();
  }

  private async heartbeat(): Promise<void> {
    const record = {
      nodeId: this.nodeId,
      port: this.port,
      pid: process.pid,
      connections: this.connections(),
      startedAt: this.startedAt,
      lastSeen: Date.now(),
    };
    await this.redis
      .multi()
      .set(gatewayKeys.node(this.nodeId), JSON.stringify(record), "EX", gatewayTtl.node)
      .sadd(gatewayKeys.nodes(), this.nodeId)
      .exec();
  }
}
