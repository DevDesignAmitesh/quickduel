import { RedisManager } from "@repo/redis";
import { PERSIST_GAME_QUEUE, type PersistGameJob } from "@repo/validators";
import { Queue } from "bullmq";

/** Where finished games go; the worker (not the game server) writes Postgres. */
export type PersistQueue = {
  add(job: PersistGameJob): Promise<void>;
  close(): Promise<void>;
};

/** BullMQ `persist-game` queue. `jobId = gid`, so a retried add never saves a game twice. */
export function createPersistQueue(): PersistQueue {
  const queue = new Queue<PersistGameJob>(PERSIST_GAME_QUEUE, {
    connection: RedisManager.getInstance().createConnection({ maxRetriesPerRequest: null }),
  });
  return {
    async add(job) {
      await queue.add(PERSIST_GAME_QUEUE, job, {
        jobId: job.gid,
        attempts: 5,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: 1000,
        removeOnFail: false,
      });
    },
    close: () => queue.close(),
  };
}
