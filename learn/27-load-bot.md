# The load-test bot

## 1. The problem

The design claims a lot: stateless gateways, a hash ring, crash takeover, a queue that absorbs database outages. But nobody had ever pushed it. Questions with no answer:

- With 2,000 players online, does the gateway keep up? What's the answer latency?
- Is the first thing to break the gateway's CPU, the matchmaker's 250 ms tick, Redis, or the worker's database writes?
- Does matchmaking stay fast when 500 people search at once?

**Naive 1: open the site in 10 browser tabs.** Ten players isn't load, and the tabs share one account (the newest kicks the others, topic 5).

**Naive 2: a script that opens 5,000 sockets and spams `ANSWER`.** The gateway's rate limit drops the spam (topic 2), and the game server rejects answers faster than 150 ms (`TOO_FAST`). You'd be measuring the anti-cheat, not the game. Real players search, wait, think for about 2 s, sometimes answer wrong, rest, and search again.

**Naive 3: log in 20,000 bots through the API first.** Each login runs bcrypt (about 100 ms of CPU), so the first 30 minutes load-test password hashing instead of the game.

## 2. The solution in one paragraph

`apps/load-bot` plays like a real user through the public protocol. A **seed script** creates bot users directly in Postgres and signs their JWTs with the server's secret, so no logins are needed. It refuses to run against a database that doesn't look local. Each **bot** connects, searches, and answers every question by computing it from the operands, after a **log-normal think time** (mean ~2 s: mostly quick, sometimes slow, like people), right 90% of the time. After `GAME_END` it rests 1–3 s and searches again. It handles errors and reconnects the way the browser client does. A **runner** starts one Bun process per 2,500 bots, spreads their start times over a ramp, holds, then adds up the processes' numbers. Latency histograms are added, not averaged. It prints a progress line every 5 s and a JSON summary at the end, with the server's own `/admin/metrics` (topic 25) next to the bots' measurements.

## 3. How it works here

**Files**

- `apps/load-bot/src/seed.ts` (bot users + `tokens.json`, `--delete`, `--i-know`)
- `apps/load-bot/src/bot.ts` → `Bot` (`onFrame`, `scheduleAnswer`, `onError`, `watch`, reconnect in `open`)
- `apps/load-bot/src/think.ts` → `thinkTimeSampler`, `standardNormal`; `src/answer.ts` → `solveQuestion`, `chooseAnswer`
- `apps/load-bot/src/stats.ts` → `LoadStats`, `mergeReports`; `src/child.ts` (one process); `src/run.ts` (the runner)
- `apps/load-bot/src/safety.ts` → `isLocalUrl`, `isLocalDatabaseUrl`, `warnIfRemote`
- Tests: `packages/tests/load-bot/unit.test.ts`, `smoke.test.ts`; docs: `apps/load-bot/README.md`

**Key code: think time** (`think.ts`):

```ts
// If ln(X) ~ Normal(mu, sigma), mean(X) = exp(mu + sigma²/2). Solve for mu from the mean we want.
const mu = Math.log(mean) - (sigma * sigma) / 2;
return () => Math.min(max, Math.max(min, Math.exp(mu + sigma * standardNormal(random))));
// min 200 ms: above the server's 150 ms TOO_FAST floor. max 15 s: no bot stalls for half a game.
```

**Key code: one question** (`bot.ts` → `scheduleAnswer`, shortened):

```ts
const wait = this.think();
if (Date.now() + wait >= this.endAt - END_MARGIN_MS) return;   // like a player watching the clock
this.answerTimer = setTimeout(() => {
  if (this.send("ANSWER", { gid, qid: q.id, answer: chooseAnswer(q, this.accuracy) })) {
    this.sentAt.set(q.id, Date.now());                          // for the client-side round trip
    this.opts.stats.answersSent++;
  }
}, wait);
// ANSWER_RESULT: record now - sentAt; if wrong, think and try the same question again
```

**Process layout:**

```
run.ts ──spawn──► child 1 (bots 0–2499)  ──ws──►┐
       ──spawn──► child 2 (bots 2500–4999) ─ws─►├─ gateway(s) ─► matchmaker / game servers / worker
          ▲  stdout: "STATS {json}" every 2 s   │
          │  stdin:  "stop"                     ┘
          └─ every 5 s: merge reports → progress line;  at the end: summary + GET /admin/metrics
```

## 4. Walkthrough: 40 bots against the real local stack

This run was actually done while building it: five real service processes, `GAME_DURATION_MS=10000`.

1. `bun run loadbot:seed -- --count 40` → 40 users and `tokens.json`.
2. `bun run loadbot:run -- --bots 40 --ramp-seconds 5 --hold-seconds 30 --per-process 20 --admin-url http://localhost:4000 --admin-token …` starts 2 child processes.
3. Bots start 125 ms apart. At t=5 s, 32 are connected; by t=10 s, all 40 are, and the first duels are under way.
4. Progress lines show duels climbing: 13 at t=15 s, 39 at t=30 s.
5. At t=35 s the runner sends `stop`; each bot cancels its search or leaves its game, and the children print their final numbers.
6. Summary:

   | | p50 | p95 | p99 |
   |---|---|---|---|
   | answer round trip, client side | 10 ms | 30 ms | 50 ms |
   | answer latency, server side | 7 ms | 30 ms | 30 ms |
   | match wait | 300 ms | 750 ms | |

   Overall: 40 duels (68.5 per minute), 462 answers (407 right, 88%), **zero errors**. The server reported 20 active duels, 40 sockets and 11 answers per second at that moment.

7. Client minus server latency is about 3 ms here: the localhost network plus the bots' own event loop. Run from a separate machine, that gap is the network.

## 5. Edge cases and failure modes

- **Answers landing after the end time.** The first smoke run had 5 `GAME_ENDED` errors: bots answered a few ms before the end, and the answer arrived after it. Bots now track `endAt` (with the same skew correction as the client, topic 14) and don't send in the last 150 ms.
- **A game that never ends.** For example, a stranded claim (topic 11). A watchdog gives up 15 s after the expected end, counts `GAME_STUCK`, and searches again.
- **A game that vanished** (`GAME_NOT_FOUND` / `NOT_IN_GAME`). The bot clears it and searches again.
- **Disconnects.** It reconnects with 500 ms · 2ⁿ backoff (max 10 s), counted as `DISCONNECT`, or `CONNECT_FAILED` if the socket never opened. Close code 4000 counts as `REPLACED` and the bot stops, like the real client.
- **The runner dies.** Children read stdin; end of input stops them, so no orphaned bots keep hammering.
- **Seeding a production database by mistake.** `seed.ts` refuses any host that isn't local without `--i-know`; the runner warns and counts down 5 s before any non-local URL.
- **Leftover data.** `--delete` removes the bots' games first, then the bots. Deleting users alone would leave game rows with no players; that happened in the first real run and was fixed.

## 6. Trade-offs

- **A custom Bun bot instead of k6.** k6 is excellent for HTTP and has WebSocket support. But this load is a *stateful conversation*: search, wait for a match, answer with think time, retry wrong answers, rest, repeat, with reconnects. That's awkward in k6's JavaScript sandbox (no npm packages, so no shared protocol types from `@repo/validators`), and k6 would need its own reimplementation of the client's logic. The Bun bot reuses the repo's types and is tested in the same suite. What you give up compared with k6:
  - built-in thresholds and pass/fail criteria
  - standard output formats (InfluxDB, Grafana)
  - k6 Cloud for distributed runs
- **Seeded tokens instead of logins.** You measure the game, not bcrypt. Login under load is untested (see Known issues).
- **Histograms for client latency.** Mergeable across processes, but bucketed (p99 = 50 means 30–50 ms).
- **2,500 bots per process.** Each bot is a socket and a few timers; one Bun process handles that comfortably, and more processes use more cores.

## 7. At 10x or 100x scale

- **One load machine** tops out around 64k connections per target `ip:port` (one local port each), and earlier on file-descriptor limits. The README lists the kernel settings: `ulimit -n`, `fs.file-max`, `ip_local_port_range`, `tcp_tw_reuse`, `somaxconn`.
- **Beyond that,** run the runner on several machines and add their summaries (the histograms add up the same way).
- **The bots must run on separate machines** from the servers, or the test measures the bots stealing CPU.

**What to watch, and what each number means:**

| Number (where) | If it climbs | Likely bottleneck |
|---|---|---|
| gateway `eventLoopLagMs`, `cpuPercent` (admin) | first sign the gateway's single thread is full | gateway: JSON parse/serialize, socket writes. Add gateways |
| answer latency p99 server-side, with gateway lag flat | Redis round trips (`MGET` presence, the fenced Lua flush) | Redis CPU (`INFO`), pipeline more |
| game-server `eventLoopLagMs` | rooms' ticks and answer handling | game servers: add nodes (the ring spreads rooms) |
| matchmaker `playersWaiting` grows, match wait p95 climbs | one leader reading the whole queue 4×/s (topic 9) | matchmaker: shard the queue |
| worker `jobsPerSec` < duels per second; job duration p95 climbs | Postgres writes ~250 ms away (topic 19) | worker/DB: more concurrency, batching |
| client RTT ≫ server latency | network, proxy (Caddy), or the bot machine itself | check the load machine's CPU first |
| `DISCONNECT` / `CONNECT_FAILED` errors | file descriptors, the accept backlog, proxy limits | kernel limits, the proxy |

## 8. Interview questions

1. **Why simulate think time instead of answering instantly?** Instant answers trip the anti-cheat floor and create a traffic pattern no real user makes. Log-normal think time matches how human reaction times are spread, so the load looks like real players.
2. **Why seed tokens instead of logging bots in?** Logins run bcrypt, which is deliberately slow. Thousands of logins would load-test password hashing, not the game. Signing tokens with the same secret skips that.
3. **How do you combine latency from several load processes?** Each process keeps a histogram with the same fixed buckets. The runner adds the counts and reads percentiles from the sum, because averaging per-process percentiles is wrong.
4. **What's the difference between the bot's latency and the server's?** The bot measures send to reply, which includes the network and the bot's own event loop. The server measures inside the system only. The gap tells you whether slowness is in your servers or in between.
5. **Why build a custom bot instead of using k6?** The load is a stateful game protocol with retries and reconnects. The custom bot reuses the repo's protocol types and client behaviour and is tested in the same suite. k6 would win on reporting and distributed runs.
6. **What limits how many connections one load machine can open?** File descriptors (one per socket) and the local port range (about 64k per target address). Past that you add machines or source IPs.

## 9. Build it yourself

Write a `thinkTime(mean, sigma)` sampler and a bot loop against a tiny fake server that sends `{q: [a, b]}` and expects the sum.

```ts
test("log-normal sampler has the right mean and is right-skewed", () => {
  const s = thinkTime(2000, 0.5, seeded(1));
  const xs = Array.from({ length: 50_000 }, s);
  const mean = xs.reduce((a, b) => a + b) / xs.length;
  const median = xs.sort((a, b) => a - b)[25_000];
  expect(mean).toBeGreaterThan(1900); expect(mean).toBeLessThan(2100);
  expect(median).toBeLessThan(mean);      // skewed: a few slow answers pull the mean up
});
```

## Known issues

- Every bot is rated 1000, so matchmaking is easier than with real, spread-out ratings.
- Login, profile and result-page traffic aren't simulated: the HTTP API is barely exercised.
- `connectedPeak` across processes is the sum of each process's peak, an upper bound rather than the true simultaneous peak.
- `duelsCompleted` is bot `GAME_END`s divided by 2, which assumes bots only play bots.
- `tokens.json` holds working 7-day credentials for the bot accounts (gitignored; delete the bots after a run against a shared environment).
