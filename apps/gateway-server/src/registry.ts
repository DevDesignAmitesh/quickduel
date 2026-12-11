import { gatewayKeys, gatewayTtl, Heartbeat, RedisManager } from "@repo/redis";
import { ONLINE_SAMPLE } from "@repo/validators";
import type { UserManager } from "./users.ts";

/**
 * Registers this gateway node in Redis and keeps it alive with heartbeats.
 * Other services treat a node as available while `gateway:node:<id>` exists;
 * if the process dies without deregistering, the key expires after `gatewayTtl.node`.
 */
export class NodeRegistry {
  private readonly heartbeat: Heartbeat;

  constructor(nodeId: string, port: number, users: Pick<UserManager, "size" | "usernames">, redis = RedisManager.getInstance().client) {
    this.heartbeat = new Heartbeat({
      key: gatewayKeys.node(nodeId),
      setKey: gatewayKeys.nodes(),
      nodeId,
      ttlSeconds: gatewayTtl.node,
      intervalMs: gatewayTtl.heartbeat * 1000,
      // `users`: a sample of usernames, merged by every gateway into the ONLINE frame
      record: () => ({ port, connections: users.size, users: users.usernames(ONLINE_SAMPLE) }),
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
