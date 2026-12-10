# 15 — worker + real-time follow-ups

Picks up the "Not done / next" list of `14-realtime-servers-implementation.md`.

## Run

```bash
bun run worker:dev      # consumes BullMQ `persist-game`
```

Run it next to `gameserver:dev`, `matchmaker:dev` and `gateway:dev`. Several workers can run at once.

## Worker (`apps/worker`)

```
src/elo.ts           eloUpdate (K = 32, zero-sum, rounded once), expectedScore
src/persist-game.ts  persistGame (one Prisma transaction), releasePlayers, InvalidGameError
src/worker.ts        createPersistWorker({ queueName?, concurrency? })
src/main.ts          boot + graceful shutdown (waits for running jobs)
packages/tests/worker/worker.test.ts
```

Per job:

1. Validate with `persistGameJobSchema`; a bad shape fails right away (`UnrecoverableError`, no retries).
2. One transaction: skip if `game.id = gid` exists (idempotent, and a unique-violation race counts as "already saved"); check both users still exist; read current SPRINT_DUEL ratings **from Postgres** (the job's `ratingBefore` is only a fallback); Elo; create `game` (FINISHED, winner, seed) + both `game_player` rows; upsert both `user_rating` (`gamesPlayed + 1`).
3. Then `releasePlayers`: delete `user:{uid}:state` **only if it is still `playing:{gid}`**, and drop `cache:profile:{uid}` (it holds the ratings).

Failures:

- Deleted player → `InvalidGameError` → players released, job failed for good.
- Anything else (DB down…) → retried by the queue (5 attempts, exponential backoff, set by the game server). After the last attempt the `failed` handler still releases the players, so nobody stays locked in a game that will never be saved.

## Online count without drift

The INCR/DECR `stats:online` counter is gone: a crashed gateway never DECRs. A gateway now sends `connections` from the other gateways' heartbeat records (`sumNodeField`) **plus its own live count**. A dead gateway drops out when its node key expires (≤ 15 s). The others' sum is refreshed on the 5 s ONLINE tick; a new socket gets the last sum + the live local count.

## `playing` TTL refresh

`claim_pair.lua` sets `playing:{gid}` for 120 s. The game server's ticker now re-arms it every 30 s (`rtTtl.playingRefreshMs`) for players of rooms still running, via `expireIfEquals`, so it never touches a state that has moved on. Longer modes and a slow worker can't free a player mid-game.

## Verified

- 146 tests pass (8 new worker tests, 2 new realtime tests).
- Smoke test with all four processes and two real DB users: game saved, ratings 1016/984, state cleared ~260 ms after `GAME_END`, and `MM_SEARCH` right away gives `MM_SEARCHING`.

## Learnings

- BullMQ `job.waitUntilFinished()` can miss the failure of an `UnrecoverableError` job; the test polls `getState()` instead.
- Python on Windows writes cp1252 by default: a non-ASCII character (`≤`) made the write fail **after** truncating the file. Always pass `encoding="utf-8"`. Files restored by `git checkout` come back CRLF (autocrlf), so normalise before matching multi-line text.

## Still open

- Crash takeover from `room:{gid}` snapshots when a game server dies or the ring changes (planned Dec 13).
- The LEAVE "grace period" only marks the player disconnected (spec §3.5: the game runs on its timer). If an auto-forfeit is wanted, it needs a rule first.
- `GET /games/:id` (result page from the snapshot / Postgres) in http-backend.
