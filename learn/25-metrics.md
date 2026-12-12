# Metrics: per-service snapshots, answer latency, /admin/metrics

## 1. The problem

Riya (1000) messages you: "the game felt laggy tonight". Arjun (1500) says matchmaking took forever. Before this change, the only number the system recorded was match wait time, printed to the matchmaker's log once a minute. You couldn't answer the basic questions:

- How many duels are running right now? How many sockets are open?
- When Kabir (1030) taps an answer, how long until the result comes back? Is it 10 ms or 900 ms?
- Is the game server's CPU at 5% or 95%? Is its event loop stalling?
- Is the worker keeping up, or are jobs failing?

**Naive 1: `console.log` everything.** Logs from five services on one VM, mixed together. You'd grep them by hand, and there's no "now": you can't ask "what's the p99 at this moment?"

**Naive 2: keep every latency sample in an array and sort it.** At 1,000 answers a second, that array grows by 3.6 million entries an hour, until the process runs out of memory.

**Naive 3: average the p99 of each gateway.** Gateway A has 10,000 answers at p99 = 20 ms; gateway B has 10 answers at p99 = 900 ms. The average, 460 ms, describes neither of them. Percentiles don't average.

## 2. The solution in one paragraph

Every service builds a small JSON **snapshot** of its own numbers and writes it to Redis every 5 s as `metrics:{nodeId}`, with a 15 s expiry, so a node that dies vanishes from the list on its own. The snapshot always holds process health (CPU %, memory, event-loop lag, uptime) plus the service's own counters. **Answer latency** is measured inside the system: the gateway already stamps `rxTs` when an answer arrives; the game server echoes it back on the reply, and the gateway records `now - rxTs` when it forwards the result to the player. Samples live in a **rolling window** with fixed memory (60 one-second buckets, each capped at 2,000 samples). Each gateway also writes a **histogram** (counts in fixed buckets), because histograms *can* be added across nodes. `GET /api/v1/admin/metrics` (protected by `ADMIN_TOKEN`) reads every live snapshot and merges the histograms into one overall p99.

## 3. How it works here

**Files and functions**

- `packages/redis/src/metrics.ts`:
  - `RollingWindow` (percentiles over the last 60 s)
  - `LatencyHistogram`, `LATENCY_BOUNDS_MS` (mergeable buckets)
  - `RateCounter` (events per second)
  - `ProcessStats` (CPU, RSS, lag, uptime)
  - `MetricsReporter` (writes the snapshot every 5 s)
  - `readMetrics` (reads all snapshots, prunes dead ids)
- `apps/gateway-server/src/server.ts` → `send` (counts messages out), `onRawMessage` (counts in), `onBusMessage` (records latency), `metrics()`
- `apps/game-server/src/game-server.ts` → `answer` (echoes `rxTs`, counts answers), `metrics()`; `sender.ts` → `rxTs` on DELIVER
- `apps/matchmaker/src/main.ts` (players waiting, matches per second, the existing `WaitStats`), `apps/worker/src/worker.ts` → `WorkerMetrics`
- `apps/http-backend/src/middlewares/admin.ts` → `adminAuth`; `services/admin.service.ts` → `adminService.metrics`

**Redis keys:** `metrics:{nodeId}` (JSON, TTL 15 s), `metrics:nodes` (SET of ids; readers remove ids whose snapshot expired).

**Message change:** `DELIVER` (game server → gateway, internal only) gets an optional `rxTs`. The frame the player receives is unchanged.

**Key code: the fixed-memory window** (`metrics.ts` → `RollingWindow.record`):

```ts
record(value: number, at = Date.now()): void {
  const slot = Math.floor(at / this.bucketMs);              // which second
  const b = this.buckets[slot % this.buckets.length]!;      // ring of 60 buckets
  if (b.slot !== slot) { b.slot = slot; b.values = []; b.seen = 0; } // a lap ago: reuse it
  b.seen++;
  if (b.values.length < this.perBucketCap) b.values.push(value);
  else {                                                    // reservoir sampling: every sample
    const j = Math.floor(this.random() * b.seen);           // has the same chance of being kept
    if (j < this.perBucketCap) b.values[j] = value;
  }
}
```

**The latency path:**

```
Kabir ─ANSWER─► gateway: rxTs = 1000 ─PUBLISH gs:─► game server: scores it
                                                     DELIVER { frame: ANSWER_RESULT, rxTs: 1000 }
Kabir ◄─ANSWER_RESULT── gateway at t=1012: answerLatency.record(1012 - 1000 = 12 ms)

every 5 s, each service:  SET metrics:gw-1 {sockets, msgs/s, p50/p95/p99, hist[28]} EX 15
GET /admin/metrics:       SMEMBERS metrics:nodes → MGET → prune dead → sum hists → overall p99
```

## 4. Walkthrough: "is it laggy?" at 21:00

1. You run `curl -H "Authorization: Bearer $ADMIN_TOKEN" https://…/api/v1/admin/metrics`.
2. The service reads `metrics:nodes` and gets `[gs-1, gw-1, mm-1, wk-1, http-7]`. It `MGET`s their snapshots; all five exist (each was written within the last 5 s).
3. In the totals: 1,180 active duels, 2,402 sockets, answer latency p50 7 ms / p95 20 ms / p99 30 ms. The system isn't slow inside.
4. In `gs-1`'s snapshot: CPU 31%, event-loop lag 4 ms. Healthy. In `mm-1`: 3 players waiting, match wait p95 1.9 s. Also healthy.
5. So the lag Riya felt is between her and the server (her network, or the proxy), not inside the system. That's exactly why latency is measured from the gateway's receive time: it separates "our servers are slow" from "the path to the user is slow". The load bot (topic 27) measures the full round trip from outside to compare.
6. If `gs-1` had crashed at 20:59, its snapshot would expire at about 20:59:15 and the next request would drop it from `metrics:nodes`.

## 5. Edge cases and failure modes

- **A dead node.** Its key expires after 15 s; `readMetrics` removes the id from the set (`metrics.ts` → `readMetrics`). This avoids the ever-growing set that the gateway and game-server registries have (topic 7).
- **A burst of 10,000 answers in one second.** The bucket keeps a uniform random 2,000 of them, so memory is bounded and percentiles stay unbiased (tested in `packages/tests/redis/metrics.test.ts`).
- **Old samples.** A bucket from more than 60 s ago is ignored on read and reset on reuse.
- **No `ADMIN_TOKEN` set.** The route answers 404, as if it didn't exist (`admin.ts`). A wrong token gets 401. The comparison is done on SHA-256 digests with `timingSafeEqual`, so response timing doesn't leak how much of the token matched.
- **Redis down.** `report()` fails, is logged, and is retried at the next interval. The services keep working; only the metrics go stale.
- **A standby matchmaker** reports `leader: false` and zero matches; the totals use the leader's `playersWaiting`.
- **HTTP in cluster mode.** Each forked process reports separately as `http-{pid}`.

## 6. Trade-offs

- **Redis snapshots + JSON instead of Prometheus + Grafana.** No new infrastructure, about 100 lines, and it fits the existing Redis-centred design. What you lose:
  - **History.** You see *now*, not a graph of the last week.
  - **Alerting.** Nothing notifies you on its own.
  - **A query language** for slicing the data.
  - **A standard format** other tools understand.

  For a 2-week, 10k-duel project, "can I see what's happening right now?" is the need, and this answers it. A Prometheus `/metrics` endpoint per service would be the next step, and the same counters would feed it.
- **Latency measured inside, not at the browser.** It doesn't include the user's network, so it isolates the system's own speed. The load bot measures the outside view.
- **Two views of latency.** A rolling window gives exact per-node percentiles, and a histogram gives mergeable but bucketed ones ("p99 = 30" means 20–30 ms). Both are cheap.
- **Push every 5 s.** At most 5 s stale, and 5 tiny writes per 5 s. Pull (Prometheus scraping) would need each service to open an HTTP port.

## 7. At 10x or 100x scale

- **Many nodes.** With 200 nodes, `/admin/metrics` returns 200 snapshots per request. Still fine for an operator, but dashboards would want the totals cached.
- **History and alerts.** You need these the moment more than one person is on call. Export to Prometheus (or OpenTelemetry) and keep these counters as the source.
- **Per-room or per-user metrics** must not go into snapshots: too many keys. Keep metrics per node and aggregate.

## 8. Interview questions

1. **Why can't you average p99s across servers?** A percentile depends on the whole distribution, and averaging ignores how many samples each server had. You add histograms (counts per bucket) and read the percentile from the sum.
2. **How do you keep a latency window from using unbounded memory?** A ring of one-second buckets covering 60 s, each capped at 2,000 samples with reservoir sampling. Old buckets are reset when the ring comes back round to them.
3. **Where exactly is answer latency measured, and why there?** From the gateway receiving the answer to the gateway forwarding the reply. That's everything inside the system (routing, scoring, Redis) and nothing outside it, so it tells you whether *the servers* are slow.
4. **How do dead nodes disappear?** Each snapshot has a 15 s TTL and is rewritten every 5 s, so a dead node's snapshot expires. The reader also removes its id from the set.
5. **Why not Prometheus?** It would add a server and a dashboard to run and secure. For "what's happening now" on a small project, Redis snapshots read through one endpoint are enough; Prometheus is the upgrade when you need history and alerts.
6. **What is event-loop lag and why measure it?** How late a timer fires compared with when it was scheduled. In a single-threaded server, high lag means everything (every message, every tick) is waiting, often before CPU looks maxed out.

## 9. Build it yourself

Implement `RollingWindow(windowMs, bucketMs, cap)` with `record(v, at)` and `percentile(p, at)`. Pass `at` explicitly so tests control time.

```ts
test("percentiles and expiry", () => {
  const w = new RollingWindow(10_000, 1_000, 100);
  for (let i = 1; i <= 100; i++) w.record(i, 5_000);
  expect(w.percentile(50, 5_000)).toBe(50);
  expect(w.percentile(99, 5_000)).toBe(99);
  expect(w.percentile(50, 15_000)).toBeNull();          // 10 s later: all gone
  for (let i = 0; i < 10_000; i++) w.record(i, 20_000);  // burst
  expect(w.values(20_000).length).toBe(100);            // capped
});
```

## Known issues

- Latency uses two clocks when the reply is delivered by a different gateway than the one that stamped `rxTs` (a player who reconnected mid-answer). That's harmless on one VM, wrong by the clock skew across machines.
- Only answers that get an `ANSWER_RESULT` are timed. Answers refused with an ERROR (`TOO_FAST`, `GAME_ENDED`) aren't.
- No history: each snapshot is the current state only. Trends need someone polling and storing the endpoint's output.
- Cluster-mode HTTP processes are named by pid, so restarts create new ids (they expire and are pruned, but the list churns).
- The merged p99 is accurate only to the histogram bucket width.
