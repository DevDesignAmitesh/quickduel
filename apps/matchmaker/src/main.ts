import { GameServerRing, MetricsReporter, RedisManager, rtKeys } from "@repo/redis";
import { env } from "./env.ts";
import { LeaderLock } from "./leader.ts";
import { Matchmaker } from "./matchmaker.ts";

const LOCK_INTERVAL_MS = 1000;
const TICK_INTERVAL_MS = 250;
const METRICS_INTERVAL_MS = 60_000;

const ring = new GameServerRing();
const lock = new LeaderLock(env.NODE_ID);
const matchmaker = new Matchmaker({ router: ring, durationMs: env.GAME_DURATION_MS });

const redis = RedisManager.getInstance().client;
const metrics = new MetricsReporter({
  redis,
  nodeId: env.NODE_ID,
  service: "matchmaker",
  collect: async () => ({
    leader: lock.isLeader,
    playersWaiting: await redis.zcard(rtKeys.pool()),
    // only the leader matches; a standby reports zeros
    matchesPerSec: matchmaker.matches.perSecond(),
    matchesTotal: matchmaker.matches.total,
    matchWaitMs: matchmaker.stats.summary(),
  }),
});

let stopped = false;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Runs `fn` every `ms`, never overlapping itself. */
function loop(name: string, ms: number, fn: () => Promise<unknown>) {
  const run = async () => {
    if (stopped) return;
    const started = Date.now();
    try {
      await fn();
    } catch (err) {
      console.error(`[matchmaker] ${name} failed:`, err);
    }
    if (!stopped) timers.set(name, setTimeout(run, Math.max(0, ms - (Date.now() - started))));
  };
  run();
}

async function main() {
  try {
    await ring.start();
  } catch (err) {
    console.error("[matchmaker] could not start (is redis up?):", err);
    process.exit(1);
  }
  console.log(`[matchmaker] ${env.NODE_ID} started`);
  metrics.start();

  loop("lock", LOCK_INTERVAL_MS, () => lock.step());
  loop("tick", TICK_INTERVAL_MS, async () => {
    if (!lock.isLeader) return;
    const { matched, ghosts } = await matchmaker.tick();
    for (const m of matched) console.log(`[matchmaker] matched ${m.players.join(" vs ")} -> ${m.gid} on ${m.owner}`);
    if (ghosts.length) console.log(`[matchmaker] removed ${ghosts.length} ghost(s)`);
  });
  timers.set(
    "metrics",
    setInterval(() => {
      const s = matchmaker.stats.summary();
      if (s.count > 0) console.log(`[matchmaker] wait time over last ${s.count} players: p50=${s.p50}ms p95=${s.p95}ms`);
    }, METRICS_INTERVAL_MS),
  );
}

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  stopped = true;
  console.log(`[matchmaker] ${signal} received, shutting down`);
  for (const t of timers.values()) clearTimeout(t);
  ring.stop();
  try {
    await metrics.stop();
    await lock.release();
    await RedisManager.getInstance().close();
  } catch (err) {
    console.error("[matchmaker] error during shutdown:", err);
  }
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

main();
