import { afterAll, describe, expect, test } from "bun:test";
import {
  LatencyHistogram,
  MetricsReporter,
  metricsKeys,
  ProcessStats,
  RateCounter,
  readMetrics,
  RedisManager,
  RollingWindow,
} from "@repo/redis";

const T0 = 1_700_000_000_000; // a whole second

describe("RollingWindow", () => {
  test("nearest-rank p50 / p95 / p99 over 1..100", () => {
    const w = new RollingWindow(60_000);
    for (let i = 1; i <= 100; i++) w.record(i, T0 + i); // all inside one second
    expect(w.summary(T0 + 500)).toEqual({ count: 100, p50: 50, p95: 95, p99: 99 });
  });

  test("order of recording doesn't matter", () => {
    const w = new RollingWindow(60_000);
    const values = Array.from({ length: 200 }, (_, i) => i + 1).sort(() => Math.random() - 0.5);
    for (const v of values) w.record(v, T0);
    expect(w.percentile(50, T0)).toBe(100);
    expect(w.percentile(99, T0)).toBe(198);
  });

  test("empty window: null percentiles", () => {
    expect(new RollingWindow().summary(T0)).toEqual({ count: 0, p50: null, p95: null, p99: null });
  });

  test("values older than the window are dropped", () => {
    const w = new RollingWindow(10_000); // 10 one-second buckets
    w.record(1_000, T0); // old and slow
    for (let s = 1; s <= 9; s++) w.record(10, T0 + s * 1000);
    expect(w.summary(T0 + 9_000).count).toBe(10); // T0's bucket is still inside
    expect(w.percentile(99, T0 + 9_000)).toBe(1_000);
    // one second later T0's bucket is out of the window
    expect(w.summary(T0 + 10_000)).toEqual({ count: 9, p50: 10, p95: 10, p99: 10 });
    expect(w.summary(T0 + 60_000).count).toBe(0);
  });

  test("a reused ring slot starts empty (no stale samples from a lap ago)", () => {
    const w = new RollingWindow(3_000);
    w.record(500, T0); // slot 0 of 3
    w.record(7, T0 + 3_000); // same ring slot, 3 s later
    expect(w.values(T0 + 3_000)).toEqual([7]);
  });

  test("memory is capped per second; the kept samples stay representative", () => {
    let seed = 42;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const w = new RollingWindow(60_000, 1_000, 100, rand);
    for (let i = 1; i <= 10_000; i++) w.record(i, T0 + 10); // a burst in one second
    const kept = w.values(T0 + 10);
    expect(kept).toHaveLength(100);
    // a uniform sample of 1..10000: median near 5000
    expect(w.percentile(50, T0 + 10)!).toBeGreaterThan(3_500);
    expect(w.percentile(50, T0 + 10)!).toBeLessThan(6_500);
  });
});

describe("LatencyHistogram", () => {
  test("percentile = upper bound of the bucket holding the rank", () => {
    const h = LatencyHistogram.from([4, 4, 4, 4, 4, 4, 4, 4, 4, 180]); // 9 in (3,5], one in (150,200]
    expect(h.summary()).toEqual({ count: 10, p50: 5, p95: 200, p99: 200 });
  });

  test("merging nodes = adding counts (what /admin/metrics does)", () => {
    const a = LatencyHistogram.from(Array(98).fill(12)); // fast gateway
    const b = LatencyHistogram.from([900, 900]); // slow gateway
    const all = new LatencyHistogram().merge(a).merge(b.counts);
    expect(all.count).toBe(100);
    expect(all.percentile(50)).toBe(15);
    expect(all.percentile(99)).toBe(1_000);
  });

  test("huge values land in the last bucket and report the largest finite bound", () => {
    expect(LatencyHistogram.from([999_999]).percentile(50)).toBe(30_000);
    expect(new LatencyHistogram().percentile(50)).toBeNull();
  });
});

describe("RateCounter", () => {
  test("rate over the window; young counters divide by their age", () => {
    const r = new RateCounter(60, T0);
    for (let s = 0; s < 10; s++) r.add(5, T0 + s * 1000);
    expect(r.perSecond(T0 + 10_000)).toBe(5);
    expect(r.total).toBe(50);
    // 70 s later everything has left the window
    expect(r.perSecond(T0 + 80_000)).toBe(0);
  });
});

describe("ProcessStats", () => {
  test("cpu, rss, lag and uptime are numbers", async () => {
    const p = new ProcessStats(20);
    p.start();
    const until = performance.now() + 60;
    while (performance.now() < until) {} // busy: block the loop
    await Bun.sleep(40);
    const s = p.sample();
    p.stop();
    expect(s.rssMb).toBeGreaterThan(0);
    expect(s.cpuPercent).toBeGreaterThan(0);
    expect(s.eventLoopLagMs).toBeGreaterThanOrEqual(30);
    expect(s.uptimeS).toBeGreaterThanOrEqual(0);
  });
});

describe("MetricsReporter + readMetrics (redis)", () => {
  const redis = RedisManager.getInstance().client;
  const id = `t-metrics-${Date.now().toString(36)}`;
  afterAll(async () => {
    await redis.del(metricsKeys.node(id));
    await redis.srem(metricsKeys.nodes(), id, `${id}-dead`);
  });

  test("writes metrics:{nodeId} with a TTL; readers prune expired ids", async () => {
    const reporter = new MetricsReporter({ redis, nodeId: id, service: "worker", collect: () => ({ jobsPerSec: 3 }) });
    await reporter.report();
    const ttl = await redis.ttl(metricsKeys.node(id));
    expect(ttl).toBeGreaterThan(10);
    expect(ttl).toBeLessThanOrEqual(15);

    await redis.sadd(metricsKeys.nodes(), `${id}-dead`); // listed, but its snapshot is gone
    const nodes = await readMetrics(redis);
    expect(nodes.find((n) => n.nodeId === id)).toMatchObject({ service: "worker", jobsPerSec: 3 });
    expect(await redis.sismember(metricsKeys.nodes(), `${id}-dead`)).toBe(0);

    await reporter.stop();
    expect(await redis.exists(metricsKeys.node(id))).toBe(0);
  });
});
