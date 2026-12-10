import { prisma } from "@repo/db";
import { RedisManager } from "@repo/redis";
import { createPersistWorker } from "./worker.ts";

const worker = createPersistWorker();

worker
  .waitUntilReady()
  .then(() => console.log("[worker] consuming persist-game"))
  .catch((err) => {
    console.error("[worker] could not start (is redis up?):", err);
    process.exit(1);
  });

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[worker] ${signal} received, finishing current jobs`);
  try {
    await worker.close(); // waits for running jobs
    await Promise.allSettled([RedisManager.getInstance().close(), prisma.$disconnect()]);
  } catch (err) {
    console.error("[worker] error during shutdown:", err);
  }
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
