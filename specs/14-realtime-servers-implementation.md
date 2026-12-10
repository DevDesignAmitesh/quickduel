# 14 — real-time servers implementation

Implements `13-realtime-servers-spec.md`: gateway (`apps/gateway-server`), matchmaker (`apps/matchmaker`), game server (`apps/game-server`).

## Run

```bash
bun run db:up
bun run gameserver:dev     # gs-1
bun run matchmaker:dev     # mm-1 (a second one waits as standby)
bun run gateway:dev        # ws on :8080
```

Node ids: `NODE_ID` if set, else `GATEWAY_NODE_ID` / `MATCHMAKER_NODE_ID` / `GAMESERVER_NODE_ID` from the root `.env`. More instances: `NODE_ID=gs-2 bun run gameserver:dev`. `GAME_DURATION_MS` (matchmaker, default 60000) sets the duel length.

Tokens must be re-issued (log in again): the gateway now needs `username` in the JWT.

## Layout

```
packages/redis/src
  keys.ts        rtKeys, rtChannels, rtTtl, gameServerKeys/Ttl
  scripts.ts     Lua: searchJoin, searchCancel, claimPair, releasePair, delIfEquals, setIfFreeOrEquals, extendLock
  registry.ts    Heartbeat (node key + set), liveNodeIds
  ring.ts        HashRing (md5, 128 vnodes), GameServerRing (rebuilds every 1 s when the list changes)
packages/validators/src/realtime.ts   zod schemas for every {t,d} message, ServerFrame types, frame(), persist-game job schema
apps/gateway-server/src
  server.ts      sockets, per-user serial queue, search/cancel/answer, deliver, online timer, KICK
  ratings.ts     SPRINT_DUEL rating lookup (on search only)
  lib/rate-limit.ts  TokenBucket (10/s, burst 20)
apps/matchmaker/src
  leader.ts      LeaderLock (SET NX PX 3000, Lua extend, stops ticking 250 ms before the lock could lapse)
  matcher.ts     ratingWindow, findPairs (pure)
  matchmaker.ts  tick: read queue, ghost cleanup, pair, claim, CREATE_ROOM
  metrics.ts     WaitStats (p50/p95 logged every 60 s)
apps/game-server/src
  game-server.ts handlers, end-of-game ticker, snapshots
  sender.ts      presence lookup + DELIVER publishes + snapshot SET in one pipeline
  persist.ts     BullMQ `persist-game` queue (jobId = gid)
packages/tests/realtime   unit.test.ts (no infra), flow.test.ts (2 gateways + game server + matchmaker, real redis)
```

## Protocol

Client → gateway: `MM_SEARCH`, `MM_CANCEL`, `ANSWER {gid,qid,answer}`, `PING`.
Gateway → client: `CONNECTED`, `ONLINE`, `MM_SEARCHING`, `MM_CANCELLED`, `PONG`, `ERROR {code}`, plus game frames: `MATCH_FOUND {gid,endAt,durationMs,you,opponent}`, `QUESTION {gid,question}`, `ANSWER_RESULT {gid,qid,ok}`, `STATE {gid,endAt,players}`, `GAME_END {gid,outcome,winnerId,scores}`.
Internal: `gs:{id}` ← `CREATE_ROOM`, `ANSWER`, `RESUME`, `LEAVE`; `gw:{id}` ← `DELIVER {to,frame}`, `KICK {uid}`.

## Decisions / differences from the spec

- **Random seed, not derived from the gid.** game-core is public and clients know the gid, so `gameIdToSeed(gid)` would let a client compute every answer. Client questions also carry no `seed`, and `qid` is the question index (the game-core id contains the seed).
- **Cross-gateway duplicate logins:** on connect `SET presence … GET` returns the old gateway, which gets a `KICK` and closes its socket. On disconnect a gateway only cancels the search / sends `LEAVE` if `presence` wasn't taken by another gateway (`delIfEquals` → -1), so the second tab keeps the search alive.
- **Per-user serial queue in the gateway, per-room serial queue in the game server**, so a LEAVE can't overtake a RESUME and STATE frames never arrive out of order.
- **Presence refresh** on every ws pong (ping every 10 s, was 30 s, so the 30 s TTL can't lapse) and on `PING`, via `setIfFreeOrEquals` so a stale socket can't steal presence back.
- **Usernames for MATCH_FOUND:** `search_join.lua` also writes `user:{uid}:name` (TTL 1 h); the matchmaker adds it to `CREATE_ROOM`. No DB query in the matchmaker or game server.
- **Matching runs in memory** on the one snapshot of the queue (ZRANGE + ZMSCORE + MGET per tick) instead of a ZRANGEBYSCORE per user: same rule (exclusive window, closest rating, ties to the older), fewer round trips.
- **CREATE_ROOM nobody received** (PUBLISH → 0) → `release_pair.lua` puts both back in the queue, keeping their join time.
- **Ending rooms:** the ticker ends rooms whose time is up *and* rooms game-core already marked ENDED (a late answer calls `isOver`, which `endExpiredRooms` then never reports). The job is queued before GAME_END goes out; if the add fails, the next tick retries.
- Ended rooms stay in memory 10 min, so a RESUME then gets `GAME_END` again.
- Over-2 KB and over-rate frames are dropped silently; invalid JSON/schema → `ERROR BAD_FRAME`.

## Learnings

- **Bun's `node:http` drops anything written to a socket inside `"upgrade"`**, so a refused handshake shows up as a bare close, not a 401 (true for the old code too; spec 12's tests had never run). Unauthenticated clients still never get a socket. The test helper accepts 0 or 401.
- **Under Bun, `server.close()` may never call back** after server-initiated ws closes (e.g. a KICK), though the port is released. `close()` waits at most 1 s.
- `quit()` on an ioredis subscriber connection can hang; use `disconnect()`.
- Python edits through bash heredocs mangled `\r\n` again; use the Edit tool for those lines.

## Not done / next

- **Worker** (`persist-game` consumer): writes Postgres, updates ratings, clears both `user:{uid}:state`. Until it exists, players stay `playing:{gid}` until the 120 s TTL runs out (≈60 s after a 60 s game) and get `ALREADY_IN_GAME` if they search again in that time.
- Ring changes during a game (a game server added or removed) move ~1/N of live games to a node that doesn't have them; crash takeover from `room:{gid}` snapshots is planned for Dec 13.
- The 10 s LEAVE grace period only marks the player disconnected; nothing else happens when it runs out (the game keeps running, as in §3.5).
- `stats:online` drifts if a gateway crashes (no DECR for its sockets). Could become a per-gateway count summed from the node records.
- Games longer than ~120 s would outlive the `playing` TTL; refresh it from the game server if longer modes come.
