import type { Redis } from "ioredis";
import { metricsKeys, metricsTtl } from "./keys.ts";

/** Nearest-rank percentile of an already sorted array; null when empty. */
function nearestRank(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

export type PercentileSummary = { count: number; p50: number | null; p95: number | null; p99: number | null };

type Bucket = { slot: number; values: number[]; seen: number };

/**
 * Samples from the last `windowMs`, in fixed memory: a ring of one-second buckets, each
 * holding at most `perBucketCap` samples. Past the cap a bucket keeps a uniform random
 * subset (reservoir sampling), so a burst can't grow memory, and percentiles stay unbiased.
 */
export class RollingWindow {
  private readonly buckets: Bucket[];

  constructor(
    readonly windowMs = 60_000,
    private readonly bucketMs = 1_000,
    private readonly perBucketCap = 2_000,
    private readonly random: () => number = Math.random,
  ) {
    const n = Math.max(1, Math.ceil(windowMs / bucketMs));
    this.buckets = Array.from({ length: n }, () => ({ slot: -1, values: [], seen: 0 }));
  }

  record(value: number, at = Date.now()): void {
    const slot = Math.floor(at / this.bucketMs);
    const b = this.buckets[slot % this.buckets.length]!;
    if (b.slot !== slot) {
      b.slot = slot; // this ring position held an older second: start over
      b.values = [];
      b.seen = 0;
    }
    b.seen++;
    if (b.values.length < this.perBucketCap) b.values.push(value);
    else {
      const j = Math.floor(this.random() * b.seen);
      if (j < this.perBucketCap) b.values[j] = value;
    }
  }

  /** Samples still inside the window at `at`. */
  values(at = Date.now()): number[] {
    const current = Math.floor(at / this.bucketMs);
    const oldest = current - this.buckets.length + 1;
    const out: number[] = [];
    for (const b of this.buckets) if (b.slot >= oldest && b.slot <= current) out.push(...b.values);
    return out;
  }

  percentile(p: number, at = Date.now()): number | null {
    return nearestRank(this.values(at).sort((a, b) => a - b), p);
  }

  summary(at = Date.now()): PercentileSummary {
    const sorted = this.values(at).sort((a, b) => a - b);
    return { count: sorted.length, p50: nearestRank(sorted, 50), p95: nearestRank(sorted, 95), p99: nearestRank(sorted, 99) };
  }
}

/**
 * Upper bounds (ms) of the latency histogram buckets; the last one catches everything.
 * Fixed and shared, so histograms from different processes can be added together.
 */
export const LATENCY_BOUNDS_MS = [
  1, 2, 3, 5, 7, 10, 15, 20, 30, 50, 75, 100, 150, 200, 300, 500, 750, 1_000, 1_500, 2_000, 3_000, 5_000, 7_500,
  10_000, 15_000, 20_000, 30_000, Number.POSITIVE_INFINITY,
] as const;

/**
 * Counts per latency bucket. Percentiles across nodes can't be averaged, but histograms can
 * be summed: that's how /admin/metrics gets one overall p99 from many gateways. A percentile
 * read from it is the bucket's upper bound, so it's accurate to the bucket width.
 */
export class LatencyHistogram {
  readonly counts: number[];

  constructor(counts?: readonly number[]) {
    this.counts = LATENCY_BOUNDS_MS.map((_, i) => counts?.[i] ?? 0);
  }

  static from(values: readonly number[]): LatencyHistogram {
    const h = new LatencyHistogram();
    for (const v of values) h.record(v);
    return h;
  }

  record(ms: number): void {
    const i = LATENCY_BOUNDS_MS.findIndex((bound) => ms <= bound);
    this.counts[i === -1 ? this.counts.length - 1 : i]!++;
  }

  merge(other: LatencyHistogram | readonly number[]): this {
    const counts = Array.isArray(other) ? other : (other as LatencyHistogram).counts;
    for (let i = 0; i < this.counts.length; i++) this.counts[i]! += counts[i] ?? 0;
    return this;
  }

  get count(): number {
    return this.counts.reduce((a, b) => a + b, 0);
  }

  /** Upper bound of the bucket holding the p-th percentile (null if empty; the last bucket reports the largest finite bound). */
  percentile(p: number): number | null {
    const total = this.count;
    if (total === 0) return null;
    const rank = Math.max(1, Math.ceil((p / 100) * total));
    let seen = 0;
    for (let i = 0; i < this.counts.length; i++) {
      seen += this.counts[i]!;
      if (seen >= rank) {
        const bound = LATENCY_BOUNDS_MS[i]!;
        return Number.isFinite(bound) ? bound : LATENCY_BOUNDS_MS[LATENCY_BOUNDS_MS.length - 2]!;
      }
    }
    return null;
  }

  summary(): PercentileSummary {
    return { count: this.count, p50: this.percentile(50), p95: this.percentile(95), p99: this.percentile(99) };
  }
}

/** Events per second over the last `windowSec` seconds (one counter per second, in a ring). */
export class RateCounter {
  private readonly slots: number[];
  private readonly stamps: number[];
  private readonly startedAt: number;
  total = 0;

  constructor(
    private readonly windowSec = 60,
    now = Date.now(),
  ) {
    this.slots = new Array(windowSec).fill(0);
    this.stamps = new Array(windowSec).fill(-1);
    this.startedAt = now;
  }

  add(n = 1, at = Date.now()): void {
    const sec = Math.floor(at / 1000);
    const i = sec % this.windowSec;
    if (this.stamps[i] !== sec) {
      this.stamps[i] = sec;
      this.slots[i] = 0;
    }
    this.slots[i]! += n;
    this.total += n;
  }

  /** Average rate over the window (or since start, if younger than the window). */
  perSecond(at = Date.now()): number {
    const sec = Math.floor(at / 1000);
    let sum = 0;
    for (let i = 0; i < this.windowSec; i++) if (this.stamps[i]! > sec - this.windowSec) sum += this.slots[i]!;
    const elapsed = Math.min(this.windowSec, Math.max(1, (at - this.startedAt) / 1000));
    return Math.round((sum / elapsed) * 100) / 100;
  }
}

export type ProcessSnapshot = {
  cpuPercent: number;
  rssMb: number;
  /** worst event-loop lag (ms) since the last snapshot */
  eventLoopLagMs: number;
  uptimeS: number;
};

/** CPU % from `process.cpuUsage()` deltas, RSS, event-loop lag (how late a timer fires), uptime. */
export class ProcessStats {
  private lastCpu = process.cpuUsage();
  private lastAt = performance.now();
  private maxLag = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly probeMs = 500) {}

  start(): void {
    if (this.timer) return;
    let expected = performance.now() + this.probeMs;
    this.timer = setInterval(() => {
      const now = performance.now();
      this.maxLag = Math.max(this.maxLag, now - expected);
      expected = now + this.probeMs;
    }, this.probeMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  sample(): ProcessSnapshot {
    const now = performance.now();
    const cpu = process.cpuUsage(this.lastCpu); // µs since the last sample
    const wallUs = Math.max(1, (now - this.lastAt) * 1000);
    this.lastCpu = process.cpuUsage();
    this.lastAt = now;
    const lag = this.maxLag;
    this.maxLag = 0;
    return {
      cpuPercent: Math.round(((cpu.user + cpu.system) / wallUs) * 1000) / 10,
      rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      eventLoopLagMs: Math.round(Math.max(0, lag)),
      uptimeS: Math.round(process.uptime()),
    };
  }
}

export type MetricsService = "gateway" | "game-server" | "matchmaker" | "worker" | "http";

export type MetricsSnapshot = {
  nodeId: string;
  service: MetricsService;
  /** when it was written (ms) */
  at: number;
  process: ProcessSnapshot;
  [key: string]: unknown;
};

export type MetricsReporterOptions = {
  redis: Redis;
  nodeId: string;
  service: MetricsService;
  /** the service's own numbers, merged into the snapshot */
  collect: () => Record<string, unknown> | Promise<Record<string, unknown>>;
  intervalMs?: number;
  ttlSeconds?: number;
};

/**
 * Writes `metrics:{nodeId}` every 5 s with a 15 s TTL, so a dead node's snapshot
 * disappears on its own, and adds the id to `metrics:nodes` so readers can find it.
 */
export class MetricsReporter {
  readonly process = new ProcessStats();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: MetricsReporterOptions) {}

  async report(): Promise<MetricsSnapshot> {
    const snapshot: MetricsSnapshot = {
      ...(await this.opts.collect()),
      nodeId: this.opts.nodeId,
      service: this.opts.service,
      at: Date.now(),
      process: this.process.sample(),
    };
    await this.opts.redis
      .pipeline()
      .set(metricsKeys.node(this.opts.nodeId), JSON.stringify(snapshot), "EX", this.opts.ttlSeconds ?? metricsTtl.snapshot)
      .sadd(metricsKeys.nodes(), this.opts.nodeId)
      .exec();
    return snapshot;
  }

  start(): void {
    if (this.timer) return;
    this.process.start();
    const tick = () => this.report().catch((err) => console.error(`[metrics] ${this.opts.nodeId}:`, err.message));
    tick();
    this.timer = setInterval(tick, this.opts.intervalMs ?? metricsTtl.intervalMs);
    this.timer.unref?.();
  }

  /** Stops reporting and removes this node's snapshot (it would expire anyway). */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.process.stop();
    await this.opts.redis
      .pipeline()
      .del(metricsKeys.node(this.opts.nodeId))
      .srem(metricsKeys.nodes(), this.opts.nodeId)
      .exec()
      .catch(() => {});
  }
}

/** Every live node's snapshot. Ids whose snapshot expired are removed from `metrics:nodes`. */
export async function readMetrics(redis: Redis): Promise<MetricsSnapshot[]> {
  const ids = await redis.smembers(metricsKeys.nodes());
  if (ids.length === 0) return [];
  const raws = await redis.mget(ids.map(metricsKeys.node));
  const dead = ids.filter((_, i) => raws[i] === null);
  if (dead.length) await redis.srem(metricsKeys.nodes(), ...dead);
  const out: MetricsSnapshot[] = [];
  for (const raw of raws) {
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw) as MetricsSnapshot);
    } catch {}
  }
  return out.sort((a, b) => a.service.localeCompare(b.service) || a.nodeId.localeCompare(b.nodeId));
}
