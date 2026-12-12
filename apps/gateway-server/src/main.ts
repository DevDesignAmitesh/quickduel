import { prisma } from "@repo/db";
import { MetricsReporter, RedisManager } from "@repo/redis";
import { env } from "./lib/env.ts";
import { NodeRegistry } from "./registry.ts";
import { createGatewayServer } from "./server.ts";

const gateway = createGatewayServer(env.NODE_ID);
const registry = new NodeRegistry(env.NODE_ID, env.PORT, gateway.users);
const metrics = new MetricsReporter({
  redis: RedisManager.getInstance().client,
  nodeId: env.NODE_ID,
  service: "gateway",
  collect: () => gateway.metrics(),
});

gateway.server.listen(env.PORT, async () => {
  try {
    await registry.register();
    await gateway.start();
  } catch (err) {
    console.error("[gateway] could not start (is redis up?):", err);
    process.exit(1);
  }
  metrics.start();
  console.log(`[gateway] node ${env.NODE_ID} listening on :${env.PORT}`);
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[gateway] ${signal} received, shutting down`);
  try {
    await metrics.stop();
    await registry.deregister();
    await gateway.close();
    await Promise.allSettled([RedisManager.getInstance().close(), prisma.$disconnect()]);
  } catch (err) {
    console.error("[gateway] error during shutdown:", err);
  }
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
