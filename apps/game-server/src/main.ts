import { gameServerKeys, gameServerTtl, Heartbeat, RedisManager } from "@repo/redis";
import { env } from "./env.ts";
import { GameServer } from "./game-server.ts";
import { createPersistQueue } from "./persist.ts";

const persist = createPersistQueue();
const gameServer = new GameServer({ nodeId: env.NODE_ID, persist });
const heartbeat = new Heartbeat({
  key: gameServerKeys.node(env.NODE_ID),
  setKey: gameServerKeys.nodes(),
  nodeId: env.NODE_ID,
  ttlSeconds: gameServerTtl.node,
  intervalMs: gameServerTtl.heartbeat * 1000,
  record: () => ({ rooms: gameServer.liveRooms }),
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
  console.log(`[game-server] node ${env.NODE_ID} ready`);
}

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[game-server] ${signal} received, shutting down`);
  try {
    await heartbeat.stop();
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
