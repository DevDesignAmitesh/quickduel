import { prisma } from "@repo/db";
import { RedisManager } from "@repo/redis";
import { env } from "./lib/env.ts";
import { NodeRegistry } from "./registry.ts";
import { createGatewayServer } from "./server.ts";

const gateway = createGatewayServer(env.GATEWAY_NODE_ID);
const registry = new NodeRegistry(env.GATEWAY_NODE_ID, env.PORT, () => gateway.users.size);

gateway.server.listen(env.PORT, async () => {
  try {
    await registry.register();
  } catch (err) {
    console.error("[gateway] could not register node in redis:", err);
    process.exit(1);
  }
  console.log(`[gateway] node ${env.GATEWAY_NODE_ID} listening on :${env.PORT}`);
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[gateway] ${signal} received, shutting down`);
  try {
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
