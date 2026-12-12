import { gameServerKeys, gameServerTtl, GameServerRing, Heartbeat, MetricsReporter, RedisManager } from "@repo/redis";
import { env } from "./env.ts";
import { GameServer } from "./game-server.ts";
import { createPersistQueue } from "./persist.ts";

/** How long a shutting-down node keeps serving after giving its leases back (spec 18 §7). */
const DRAIN_MS = 2_000;

const persist = createPersistQueue();
// Watches the other game servers, so this node takes over rooms of nodes that die (spec 18).
const ring = new GameServerRing();
const gameServer = new GameServer({ nodeId: env.NODE_ID, persist, ring });
const heartbeat = new Heartbeat({
  key: gameServerKeys.node(env.NODE_ID),
  setKey: gameServerKeys.nodes(),
  nodeId: env.NODE_ID,
  ttlSeconds: gameServerTtl.node,
  intervalMs: gameServerTtl.heartbeat * 1000,
  record: () => ({ rooms: gameServer.liveRooms }),
});

const metrics = new MetricsReporter({
  redis: RedisManager.getInstance().client,
  nodeId: env.NODE_ID,
  service: "game-server",
  collect: () => gameServer.metrics(),
});

async function main() {
  try {
    // Subscribe before announcing ourselves, so no CREATE_ROOM is published into the void.
    await gameServer.start();
    await heartbeat.start();
  } catch (err) {
    console.error("[game-server] could not start (is redis up?):", err);
    process.exit(1);
  }
  metrics.start();
  console.log(`[game-server] node ${env.NODE_ID} ready`);
}

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[game-server] ${signal} received, handing rooms over and shutting down`);
  try {
    // 1. Give the leases back, 2. leave the ring: survivors take the rooms over within ~1 s
    //    instead of waiting ~5 s for the leases to expire.
    await metrics.stop();
    await gameServer.releaseAll();
    await heartbeat.stop();
    // 3. Keep serving meanwhile: writes stay fenced, and a room taken over is forwarded to its new owner.
    await Bun.sleep(DRAIN_MS);
    await gameServer.stop();
    await persist.close();
    await RedisManager.getInstance().close();
  } catch (err) {
    console.error("[game-server] error during shutdown:", err);
  }
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

main();
