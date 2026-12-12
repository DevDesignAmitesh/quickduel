import { RateCounter, RedisManager, RollingWindow } from "@repo/redis";
import { PERSIST_GAME_QUEUE, persistGameJobSchema, type PersistGameJob } from "@repo/validators";
import { UnrecoverableError, Worker, type Job } from "bullmq";
import { InvalidGameError, persistGame, releasePlayers, type PersistResult } from "./persist-game.ts";

/** Counters for `metrics:{nodeId}`, fed by the worker's completed/failed events. */
export class WorkerMetrics {
  readonly done = new RateCounter();
  /** every failed attempt (retries included) */
  readonly failedAttempts = new RateCounter();
  /** jobs that failed for good (out of retries or unrecoverable) */
  failedFinal = 0;
  /** processedOn -> finishedOn, last 60 s */
  readonly duration = new RollingWindow(60_000);

  snapshot() {
    const d = this.duration.summary();
    return {
      jobsPerSec: this.done.perSecond(),
      jobsDone: this.done.total,
      failedAttempts: this.failedAttempts.total,
      failedJobs: this.failedFinal,
      jobDurationMs: { count: d.count, p50: d.p50, p95: d.p95 },
    };
  }
}

export type PersistWorkerOptions = {
  queueName?: string;
  concurrency?: number;
  metrics?: WorkerMetrics;
};

/**
 * Consumes `persist-game` (spec 13 §3.6): saves the game + ratings to Postgres, then
 * clears both `user:{uid}:state` keys so the players can search again.
 */
export function createPersistWorker(opts: PersistWorkerOptions = {}): Worker<PersistGameJob, PersistResult> {
  const worker = new Worker<PersistGameJob, PersistResult>(
    opts.queueName ?? PERSIST_GAME_QUEUE,
    async (job) => {
      const parsed = persistGameJobSchema.safeParse(job.data);
      if (!parsed.success) throw new UnrecoverableError(`invalid persist-game job: ${parsed.error.issues[0]?.message}`);
      const data = parsed.data;

      let result: PersistResult;
      try {
        result = await persistGame(data);
      } catch (err) {
        if (!(err instanceof InvalidGameError)) throw err; // retried with backoff
        await releasePlayers(data);
        throw new UnrecoverableError(err.message);
      }
      await releasePlayers(data);
      return result;
    },
    {
      connection: RedisManager.getInstance().createConnection({ maxRetriesPerRequest: null }),
      concurrency: opts.concurrency ?? 8,
    },
  );

  const metrics = opts.metrics;
  worker.on("completed", (job: Job<PersistGameJob, PersistResult>, result) => {
    if (metrics) {
      metrics.done.add();
      if (job.processedOn && job.finishedOn) metrics.duration.record(job.finishedOn - job.processedOn);
    }
    const change = result.ratings.map((r) => `${r.uid.slice(0, 8)} ${r.before}->${r.after}`).join(", ");
    console.log(`[worker] game ${job.data.gid} ${result.saved ? `saved (${change})` : "already saved"}`);
  });
  worker.on("failed", (job, err) => {
    if (!job) return;
    const final = err instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);
    if (metrics) {
      metrics.failedAttempts.add();
      if (final) metrics.failedFinal++;
    }
    console.error(`[worker] game ${job.data?.gid} failed${final ? " for good" : ", will retry"}:`, err.message);
    // Out of retries: don't leave the players locked in a game that will never be saved.
    if (final && Array.isArray(job.data?.players)) {
      releasePlayers(job.data).catch((e) => console.error("[worker] release failed:", e.message));
    }
  });
  worker.on("error", (err) => console.error("[worker]", err.message));
  return worker;
}
