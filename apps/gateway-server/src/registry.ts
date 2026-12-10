import { gatewayKeys, gatewayTtl, Heartbeat, RedisManager } from "@repo/redis";

/**
 * Registers this gateway node in Redis and keeps it alive with heartbeats.
 * Other services treat a node as available while `gateway:node:<id>` exists;
 * if the process dies without deregistering, the key expires after `gatewayTtl.node`.
 */
export class NodeRegistry {
  private readonly heartbeat: Heartbeat;

  constructor(nodeId: string, port: number, connections: () => number, redis = RedisManager.getInstance().client) {
    this.heartbeat = new Heartbeat({
      key: gatewayKeys.node(nodeId),
      setKey: gatewayKeys.nodes(),
      nodeId,
      ttlSeconds: gatewayTtl.node,
      intervalMs: gatewayTtl.heartbeat * 1000,
      record: () => ({ port, connections: connections() }),
      redis,
    });
  }

  register(): Promise<void> {
    return this.heartbeat.start();
  }

  deregister(): Promise<void> {
    return this.heartbeat.stop();
  }
}
