import { prisma } from "@repo/db";
import { MetricsReporter, RedisManager } from "@repo/redis";
import { createPersistWorker, WorkerMetrics } from "./worker.ts";

/** Unique per worker process (e.g. wk-1); only used to name its metrics snapshot. */
const NODE_ID = process.env.NODE_ID || process.env.WORKER_NODE_ID || "wk-1";

const stats = new WorkerMetrics();
const worker = createPersistWorker({ metrics: stats });
const metrics = new MetricsReporter({
  redis: RedisManager.getInstance().client,
  nodeId: NODE_ID,
  service: "worker",
  collect: () => stats.snapshot(),
});
metrics.start();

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
    await metrics.stop();
    await worker.close(); // waits for running jobs
    await Promise.allSettled([RedisManager.getInstance().close(), prisma.$disconnect()]);
  } catch (err) {
    console.error("[worker] error during shutdown:", err);
  }
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
