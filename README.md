# QuickDuel ⚡

Realtime 1v1 mental-math duels. Two players get the same questions, race the clock for 60 seconds, and the winner takes Elo.

**Live:** [games.amitesh.work](https://games.amitesh.work)

## About

QuickDuel is a small multiplayer game backed by a horizontally scalable realtime system:

- **Matchmaking by rating.** Players are paired by Elo, with a search window that widens the longer they wait, oldest first.
- **Server-authoritative play.** The server owns the questions, the clock and the score. Clients only send answers, and frame-size and rate limits stop floods.
- **Stateless gateways.** Any gateway can serve any player. Redis presence and per-node channels route every message.
- **Survives failures.** A dropped connection resumes mid-game. If a game server dies, another takes over its rooms from Redis snapshots, and epoch fencing stops a stale server from writing.
- **Durable results.** Finished games go through a BullMQ queue and are saved exactly once in one Postgres transaction, with ratings updated in the same step.

## Tech stack

| Layer | Tools |
|---|---|
| Frontend | Next.js 16, React 19, Tailwind CSS 4, Redux Toolkit (RTK Query) |
| Backend | Bun, TypeScript, Express 5 (REST), `ws` (WebSockets), BullMQ |
| Data | PostgreSQL 17 (Neon in production) via Prisma 7, Redis 7 (ioredis) |
| Shared | zod schemas for every API and realtime message, JWT + bcrypt auth |
| Monorepo | Turborepo, Bun workspaces |
| Infra | Docker (one image for all backend services), GitHub Actions, Hostinger VPS + Caddy, Vercel (client) |

## Folder structure

```text
apps/
  client/            Next.js frontend
  http-backend/      REST API: auth, profiles, friends, games, admin metrics
  gateway-server/    WebSocket gateway: auth, presence, routing
  matchmaker/        pairs players and assigns games to game servers
  game-server/       runs live games
  worker/            saves finished games and updates Elo
  load-bot/          fake players for load testing
packages/
  game-core/         pure game rules: rooms, seeded questions, scoring
  redis/             Redis client, keys, Lua scripts, hash ring, cache, metrics
  db/                Prisma schema, migrations, seed, client
  validators/        zod schemas shared by client and servers
  tests/             bun test suites for every app and package
ops/backend.dockerfile   one image for every backend service
deploy/                  production compose file + .env example
.github/workflows/       CI: test, build image, deploy to the VPS
docker-compose.yml       local Postgres + Redis, and the full backend (profile "app")
```

## Components

| Component | What it does | Key files |
|---|---|---|
| **client** | Landing, home, live game, search, results, profiles, friends. REST through RTK Query, realtime through one WebSocket client with reconnect. | `src/pages-x/*`, `src/lib/realtime/client.ts`, `src/store/api.ts`, `src/providers/*` |
| **http-backend** | Sign-up/login (bcrypt, 7-day JWT), profiles, paginated game history, follows, game results (from Postgres, or from the live Redis snapshot), `/admin/metrics`. Read-through Redis cache. | `src/app.ts`, `src/controllers/*`, `src/services/*`, `src/repos/*` |
| **gateway-server** | Checks the JWT before accepting a socket, tracks presence and the online count, keeps each user's messages in order, forwards answers to the right game server via the hash ring, and relays game frames back. | `src/server.ts`, `src/users.ts`, `src/registry.ts` |
| **matchmaker** | Leader-elected, so extra instances wait on standby. Reads the Redis pool, pairs by rating, claims both players atomically, picks a game server with consistent hashing, and re-queues if room creation fails. | `src/matchmaker.ts`, `src/matcher.ts`, `src/leader.ts` |
| **game-server** | Hosts rooms built from `game-core`, checks answers, runs a 250 ms ticker that ends games, writes a room snapshot with every frame, and takes over rooms from dead servers using leases and epochs. | `src/game-server.ts`, `src/persist.ts`, `src/sender.ts` |
| **worker** | BullMQ consumer: one idempotent transaction per finished game (game + players + Elo, K = 32), then frees the players. | `src/worker.ts`, `src/persist-game.ts`, `src/elo.ts` |
| **load-bot** | Seeds bot accounts with signed tokens, then runs thousands of bots that play like people (think time, mistakes, reconnects) and reports latency and throughput. | `src/seed.ts`, `src/run.ts`, `src/bot.ts` |
| **game-core** | Pure, deterministic rules: one seed gives both players the same questions, and scores are running totals. | `src/rooms.ts`, `src/questions.ts`, `src/players.ts` |
| **redis** | Typed keys and TTLs, Lua scripts (search lock, claim pair, fenced writes), node registry and heartbeats, hash ring, cache helpers, metrics snapshots. | `src/keys.ts`, `src/scripts.ts`, `src/ring.ts`, `src/registry.ts` |
| **db** | Schema: `User`, `UserRating`, `Follow`, `GameMode`, `Game`, `GamePlayer`. | `prisma/schema.prisma`, `prisma/seed.ts` |
| **validators** | zod schemas for auth, friends, games and every realtime frame. | `src/realtime.ts`, `src/games.ts` |
| **tests** | Unit and integration tests against real Postgres + Redis: HTTP API, gateway, full realtime flow, crash takeover, worker, cache, load-bot smoke test. | `realtime/flow.test.ts`, `realtime/takeover.test.ts` |

## Architecture

<!-- TODO: system architecture diagram -->
![System architecture](docs/images/architecture.png)

<!-- TODO: one duel, end to end (sequence diagram) -->
![Duel lifecycle](docs/images/duel-lifecycle.png)

<!-- TODO: deployment diagram -->
![Deployment](docs/images/deployment.png)

**One duel, end to end:**

1. The player taps Play. The gateway runs an atomic search script, so one account can only queue once.
2. The matchmaker leader pairs two players by rating, claims both, and picks a game server on the hash ring.
3. The game server creates the room from one seed and writes a Redis snapshot with every frame.
4. Answers flow through the gateway in order and are checked by the server. A dropped connection reconnects and resumes.
5. If the game server dies, another server takes over the room from its snapshot.
6. At the end time, the ticker finishes the game and queues a save job.
7. The worker saves the game and the new ratings in one transaction. The result page shows ENDED, then FINISHED.

## Load test

Measured against production on 13 Dec 2026 with `apps/load-bot`: real bots playing full duels over `wss://`.

**Result:** about **5–6 finished duels per second (300–360 a minute)** with about **900 players connected at once**. Nothing went down.

**Setup**

| | |
|---|---|
| Server | Hostinger KVM 2 (Mumbai): 2 vCPU, 8 GB RAM, shared with other apps and Caddy |
| Stack | 2 gateways, 3 game servers, 1 matchmaker, 1 http, Redis, 1 worker (later 6) |
| Database | Neon Postgres, us-east-2: about 250–330 ms per round trip from the VPS |
| Load generator | One Windows laptop on home internet |
| Bots | 12,000 accounts rated 1000. Answers are 90% right after about 2 s of thinking, with 1–3 s rest between duels |
| Duel | Sprint Duel, 60 s |

**Runs**

| # | Bots asked | Connected (peak) | Workers | Duels done | Duels/min | Answer RTT p50/p95/p99 (ms) | Match wait p50/p95 (ms) |
|---|---|---|---|---|---|---|---|
| 1 | 500 | 500 | 1 | 292 in 150 s | 117 | 50 / 75 / 100 | 750 / 5,000 |
| 2 | 500 | 500 | 6 | 500 in 180 s | 167 | 50 / 75 / 150 | 750 / 1,500 |
| 3 | 1,000 | 913 | 6 | 929 in 180 s | 310 | 50 / 75 / 500 | 1,500 / 7,500 |
| 4 | 1,500 | 936 | 6 | 921 in 180 s | 307 | 50 / 75 / 300 | 2,000 / 10,000 |
| 5 | 1,500 (3 processes) | 908 | 6 | 284 in 50 s | 340 | 50 / 100 / 1,000 | 1,500 / 3,000 |
| 6 | 1,500 | 910 | 6 | 481 in 80 s | 361 | 50 / 75 / 200 | 3,000 / 7,500 |

**VPS peaks** (container CPU is % of one core, summed per service; 2 cores = 200%)

| # | Load avg | Total CPU | Memory | Gateways | Game servers | Workers | Redis |
|---|---|---|---|---|---|---|---|
| idle | 0.5 | ~10% | 2.1 GB | 1% | 3% | 1% | 1% |
| 1 | 2.1 | 83% | 2.3 GB | ~33% | ~23% | 12% | 9% |
| 3 | 4.7 | 100% | 3.1 GB | 42% | 35% | 68% | 11% |
| 6 | 3.1 | 91% | 3.2 GB | 38% | 31% | 52% | 10% |

**What we found**

1. **Saving games was the first limit.** A player can't search again until their last game is saved. Each save is about 8–10 queries, and each one crosses Mumbai → Ohio, so a save takes about 3 s. One worker managed only about 2.5 saves a second, which capped the whole system at about 150 duels a minute. **Six workers raised that to about 20 saves a second** with no code change.
2. **The VPS CPU fills up at about 900 players.** Both cores ran at 90–100%. Answer p99 rose from 100 ms to 300–1,000 ms (p50 stayed at 50 ms), and match wait p95 rose to 7.5–10 s.
3. **The laptop couldn't open more than about 900 connections.** New connections stalled in `SYN_SENT`. That's a limit of the home network or the per-IP anti-DDoS limit, not of the servers.

**Next steps, cheapest first:** keep 6 workers; free players when the game ends instead of after the save; put Postgres next to the VPS; generate load from datacenter machines; give the games stack its own CPU.

## Running locally

**Prerequisites:** [Bun](https://bun.sh) 1.3.5+. For the Docker path, Docker with Compose v2.

```bash
bun install
```

### With Docker

The `app` profile builds `ops/backend.dockerfile` and runs Postgres, Redis, migrations + seed, and all five backend services:

```bash
docker compose --profile app up -d --build   # http on :4000, gateway on :8080
cd apps/client && bun dev                    # client on http://localhost:3000
```

The client defaults to `http://localhost:4000/api/v1` and `ws://localhost:8080`. To stop the backend: `docker compose --profile app down`. You can override `JWT_SECRET`, `CORS_ORIGINS` or `ADMIN_TOKEN` in your shell or in a root `.env`.

### Without Docker

1. Run **Postgres 17** and **Redis 7** yourself (or start only those two in Docker with `bun run db:up`).
2. Create a root `.env`:

   ```env
   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/games
   REDIS_URL=redis://localhost:6379
   JWT_SECRET=dev-secret-change-me
   GATEWAY_NODE_ID=gw-1
   MATCHMAKER_NODE_ID=mm-1
   GAMESERVER_NODE_ID=gs-1
   # optional
   # HTTP_PORT=4000
   # GATEWAY_PORT=8080
   # ADMIN_TOKEN=...          enables GET /api/v1/admin/metrics
   # CORS_ORIGINS=http://localhost:3000
   ```

3. Set up the database:

   ```bash
   bun run db:generate
   bun run db:migrate
   bun run db:seed
   ```

4. Start each service in its own terminal:

   ```bash
   bun run http:dev
   bun run gateway:dev
   bun run matchmaker:dev
   bun run gameserver:dev
   bun run worker:dev
   cd apps/client && bun dev
   ```

### Tests

The tests need Postgres and Redis running (`bun run db:up`) and the root `.env`:

```bash
bun run test
```

### Load bot (local)

```bash
bun run loadbot:seed -- --count 100              # bot accounts + tokens
bun run loadbot:run -- --bots 100 --ramp-seconds 30 --hold-seconds 60
bun run loadbot:seed -- --delete                 # clean up
```

## Deployment

On every push to `main` that touches the backend, GitHub Actions runs the test suite against throwaway Postgres + Redis, builds one image from `ops/backend.dockerfile` and pushes it to Docker Hub. It then copies `deploy/docker-compose.yml` to the VPS, runs migrations, and starts every service behind Caddy. To roll back, set `GAMES_IMAGE_TAG` to an older commit sha. Vercel deploys the client.
