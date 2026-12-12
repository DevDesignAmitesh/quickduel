import { LatencyHistogram, readMetrics, RedisManager, type MetricsSnapshot } from "@repo/redis";

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export const adminService = {
  /** Every live node's snapshot (dead ones have expired) plus cluster-wide totals. */
  async metrics() {
    const nodes = await readMetrics(RedisManager.getInstance().client);
    const of = (service: MetricsSnapshot["service"]) => nodes.filter((n) => n.service === service);

    // Percentiles can't be averaged across gateways; their histograms can be added.
    const latency = new LatencyHistogram();
    for (const gw of of("gateway")) {
      if (Array.isArray(gw.answerLatencyHist)) latency.merge(gw.answerLatencyHist as number[]);
    }
    const leader = of("matchmaker").find((m) => m.leader === true);

    return {
      at: new Date().toISOString(),
      totals: {
        nodes: nodes.length,
        activeDuels: of("game-server").reduce((s, n) => s + num(n.activeDuels), 0),
        sockets: of("gateway").reduce((s, n) => s + num(n.sockets), 0),
        answersPerSec: of("game-server").reduce((s, n) => s + num(n.answersPerSec), 0),
        playersWaiting: leader ? num(leader.playersWaiting) : (of("matchmaker")[0]?.playersWaiting ?? null),
        jobsPerSec: of("worker").reduce((s, n) => s + num(n.jobsPerSec), 0),
        failedJobs: of("worker").reduce((s, n) => s + num(n.failedJobs), 0),
        /** from the merged histograms: accurate to the bucket width (e.g. 30 -> "between 20 and 30 ms") */
        answerLatencyMs: latency.summary(),
      },
      nodes,
    };
  },
};
