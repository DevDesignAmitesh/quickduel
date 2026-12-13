# Load test: production, 13 Dec 2026

How much the deployed games backend can take, measured from one laptop with the
[load bot](../apps/load-bot/README.md). The bots play real duels against the production stack:
they connect over `wss://games-ws-be.amitesh.work`, search, answer every question, and search again.

**Short answer:** the stack topped out at about **5–6 duels finished per second (300–360 per minute)**,
with about **900 players connected at once**. At that point:

- the VPS CPU was at 90–100%, with a load average of 3–4.7 on 2 cores
- the laptop's network couldn't open any more connections

Nothing went down. The first target, 10,000 duels per second, is about 1,700 times this. See
[What 10,000 duels/second would take](#what-10000-duelssecond-would-take).

## Setup

| | |
|---|---|
| Server | Hostinger KVM 2, Mumbai: **2 vCPU, 8 GB RAM**. Also runs Caddy (TLS for every site), the cex stack and skribbl. |
| Games stack | **2 gateways** (gw-1, gw-2), **3 game servers** (gs-1…3), 1 matchmaker, 1 http, Redis, and **1 worker**, later **6 workers** (see run 2). All in `deploy/docker-compose.yml`. |
| Database | Neon Postgres, **us-east-2 (Ohio)**. About 250–330 ms per round trip from the VPS. |
| Load generator | Windows laptop: 4 threads, 16 GB RAM, home internet. `bun src/run.ts` from `apps/load-bot`. |
| Bots | 12,000 seeded accounts, all rated 1000. Answers are 90% right, with about 2 s think time. A bot rests 1–3 s between duels. |
| Duel | Sprint Duel, 60 s. |
| Server samples | Every ~5 s over SSH: load average, total CPU (from `top`), memory, and `docker stats` per container. |

The bot accounts and their games were deleted after the test (12,000 users, 4,835 games).

## Runs

Container CPU numbers are `docker stats` percentages of one core, summed across the instances of that service
(2 cores = 200%).

| # | Bots asked | Connected (peak) | Workers | Duels done | Duels/min | Answer RTT p50/p95/p99 (ms) | Match wait p50/p95 (ms) | Errors |
|---|---|---|---|---|---|---|---|---|
| 1 | 500 | 500 | 1 | 292 in 150 s | 117 | 50 / 75 / 100 | 750 / 5,000 | 4,927 `ALREADY_IN_GAME` |
| 2 | 500 | 500 | 6 | 500 in 180 s | 167 | 50 / 75 / 150 | 750 / 1,500 | 1,315 `ALREADY_IN_GAME` |
| 3 | 1,000 | 913 | 6 | 929 in 180 s | 310 | 50 / 75 / 500 | 1,500 / 7,500 | 2,967 `ALREADY_IN_GAME`, 564 `CONNECT_FAILED`, 4 `INTERNAL`, 11 other |
| 4 | 1,500 | 936 | 6 | 921 in 180 s | 307 | 50 / 75 / 300 | 2,000 / 10,000 | 2,598 `ALREADY_IN_GAME`, 3,462 `CONNECT_FAILED` |
| 5 | 1,500 (3 processes) | 908 | 6 | 284 in 50 s | 340 | 50 / 100 / 1,000 | 1,500 / 3,000 | 970 `ALREADY_IN_GAME`, 530 `CONNECT_FAILED` |
| 6 | 1,500 | 910 | 6 | 481 in 80 s | 361 | 50 / 75 / 200 | 3,000 / 7,500 | 1,061 `ALREADY_IN_GAME`, 1,435 `CONNECT_FAILED` |

What the VPS did during each run (peaks):

| # | Load avg (1 min) | Total CPU | Memory used | Gateways CPU | Game servers CPU | Workers CPU | Redis CPU | Caddy CPU |
|---|---|---|---|---|---|---|---|---|
| idle | 0.5 | ~10% | 2.1 GB | 1% | 3% | 1% | 1% | 0% |
| 1 | 2.1 | 83% | 2.3 GB | ~33% | ~23% | 12% (1 worker) | 9% | 5% |
| 2 | 4.3 | 96% | 2.9 GB | 41% | 40% | 84% | 11% | 7% |
| 3 | 4.7 | 100% | 3.1 GB | 42% | 35% | 68% | 11% | 20% |
| 4 | 3.1 | 94% | 3.2 GB | 58% | 66% | 55% | 14% | 17% |
| 5 | 3.5 | 97% | 3.1 GB | 32% | 28% | 53% | 7% | 10% |
| 6 | 3.1 | 91% | 3.2 GB | 38% | 31% | 52% | 10% | 16% |

Run 1's server row comes from samples I read during the run; that part of the log was overwritten when the monitor restarted.
Load is spread evenly: the gateways took 1,169 and 1,157 connections in run 3, and the three game servers had about the same CPU each.

## What we found

### 1. Saving games was the first limit: 2.5 duels/second with one worker

A player can't start a new duel until the worker has saved their last one to Postgres. The worker clears
`user:{id}:state` only after the save (`apps/worker/src/persist-game.ts`).

- Each save is one transaction of about 8–10 queries run one after another.
- Every query crosses Mumbai → Ohio and back, about 300 ms, so one save takes **about 3 s**.
- The worker runs 8 saves at a time, so it managed **about 2.5 saves per second**. That caps the **whole system at about 150 duels/minute**, however many gateways or game servers there are.
- In run 1, all 500 bots finished their first duel, then sat blocked for about a minute. Every search in that time got `ALREADY_IN_GAME`.
- Some saves also timed out waiting for a free database connection (`Unable to start a transaction in the given time`). They were retried and succeeded.

**Fix without a code change:** run more workers. With **6 workers**, saves peaked at **about 20 per second**, 8 times more. Bots then
played back-to-back duels (run 2), and `ALREADY_IN_GAME` dropped from 4,927 to 1,315. During bursts there were 121 save retries
for the same connection-wait reason, and none failed permanently. More workers is safe for ratings: a player's next game can't
start before their last one is saved, so two workers never update the same player at once.

What's left of `ALREADY_IN_GAME` is the short wait for the save, at most a few seconds now. Removing it needs a code change:
free the player when the game ends and save in the background. Fewer queries per save, or a database nearer the VPS, would also help.

### 2. The VPS CPU fills up at about 900 players

From run 2 on, the 2 cores were at **90–100% with a load average of 3–4.7**, so about twice as much work was waiting as the cores could run.
Signs of strain:

- answer latency p99 rose from 100 ms to 300–1,000 ms (p50 stayed at 50 ms)
- match wait p95 rose to 7.5–10 s
- the gateway had 4 Redis command timeouts (`INTERNAL`)

Who used the CPU at the peak: workers (about a third, mostly the Postgres client), gateways, game servers, Caddy (TLS) and Redis. The
other apps on the box (cex, skribbl) share the same 2 cores.

So on this box, about **900–1,000 players at once (about 450 duels at once, 5–6 finished per second)** is the practical ceiling.
Going higher would mean slower answers for everyone, including real players.

### 3. The laptop's network can't open more than about 900 connections

From run 3 on, the bots never got past **about 910–936 connections**, even when asked for 1,500, and also when split across 3 processes (run 5).
In the middle of run 6:

- the laptop showed **897 `ESTABLISHED` and 600 `SYN_SENT`** connections to the VPS: new connections got no reply
- an SSH connection from the laptop to the VPS also timed out at that moment, and worked again after the run

The VPS firewall has no per-IP rules, and Caddy wasn't near its file limit (524k). So the cap is on the network path from the
laptop: the home router's or ISP's limit on open connections, or Hostinger's anti-DDoS limit per source IP. It isn't the game
servers. Those failed connections are the `CONNECT_FAILED` errors in runs 3–6.

The two limits met at about the same point: the server's CPU was full at about the same number of players the laptop could connect.

## What 10,000 duels/second would take

A duel lasts 60 s plus a few seconds between games. So 10,000 duels finishing per second means about **600,000 duels running at
once, about 1.2 million players connected**. Compared with what we measured:

| | Measured | Needed for 10k/s | Gap |
|---|---|---|---|
| Duels finished per second | 5–6 | 10,000 | about 1,700x |
| Players connected at once | about 900 | about 1,200,000 | about 1,300x |
| Game saves per second | about 20 peak (6 workers) | 10,000 | about 500x |
| Load generators | 1 laptop (about 900 connections) | about 1,300+ IPs at this per-IP limit; fewer with Linux machines on datacenter networks (64k ports each) | |

Straight-line scaling (a rough guess, not measured) would need **hundreds of 2-vCPU machines' worth of gateway and game-server
capacity**, plus a database that can take about 10,000 transactional writes per second. That also means a database next to the app
servers, not 300 ms away.

## Next steps, from cheapest to most work

1. **Keep the 6 workers**, already in `deploy/docker-compose.yml`. This alone raised the save ceiling from about 2.5 to about 20 per second.
2. **Free players at game end** (code change): no waiting on the database before the next search.
3. **Put the database near the VPS** (a Neon region in or near India, or Postgres on the VPS). Saves go from about 3 s to tens of ms.
4. **Load-generate from datacenter machines** (2–3 small Linux VPSes, after raising `ulimit -n` and the port range; see the load-bot README).
   The laptop's home network can't go past about 900 connections.
5. **Give the games stack its own CPU**: a dedicated VPS, or a bigger plan. The cex and skribbl apps share these 2 cores, and Caddy's TLS
   work for every site runs here too.

## Reproducing

```sh
# on the VPS (secrets stay there): seed bot accounts into the production DB
docker compose run --rm --no-deps -T --user root -v /root/loadbot/load-bot:/app/apps/load-bot \
  -w /app/apps/load-bot http bun src/seed.ts --count 12000 --i-know
# (the load-bot folder needs a node_modules symlink to /app/apps/http-backend/node_modules)

# on the load machine, with tokens.json copied into apps/load-bot/
cd apps/load-bot
bun src/run.ts --bots 1000 --ramp-seconds 30 --hold-seconds 150 --gateway-url wss://games-ws-be.amitesh.work

# afterwards: delete the bots and their games (run on the VPS like the seed)
bun src/seed.ts --delete --i-know
```

Raw per-run JSON summaries were saved under `apps/load-bot/results/` on the laptop (gitignored).
