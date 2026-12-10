# 13 — Real-time servers spec (gateway, matchmaker, game server)

## Shared rules (all three servers)

- Every process reads its id from env: `NODE_ID` (e.g. `gw-1`, `mm-1`, `gs-1`). Never hard-code it.
- Every process registers in Redis and sends a heartbeat. Others treat it as dead when the key expires.
- Each gateway and game server SUBSCRIBEs once, at boot, to its own channel:
  - gateway → `gw:{NODE_ID}`
  - game server → `gs:{NODE_ID}`
- Every message is `{ t: "TYPE", d: { ... } }`, validated with zod before use.
- Any state change that touches more than one key goes through a Lua script (atomic).

### Redis keys

| Key                                          | Type                                | Value                                           | Written by                                |
| -------------------------------------------- | ----------------------------------- | ----------------------------------------------- | ----------------------------------------- |
| `gateway:node:{id}` / `gameserver:node:{id}` | STRING, TTL                         | node record (heartbeat)                         | that node                                 |
| `presence:{uid}`                             | STRING, TTL 30 s                    | gateway NODE_ID the user is connected to        | gateway                                   |
| `user:{uid}:state`                           | STRING, TTL                         | `searching` or `playing:{gid}` (missing = idle) | Lua scripts, worker                       |
| `users:pool`                                 | ZSET                                | member uid, score rating                        | gateway (join/cancel), matchmaker (claim) |
| `users:joined`                               | ZSET                                | member uid, score joinedAt (ms)                 | same as above                             |
| `lock:matchmaker`                            | STRING, PX 3000                     | NODE_ID of the leader                           | matchmaker                                |
| `room:{gid}`                                 | STRING (JSON), TTL 10 min after end | snapshot of the room                            | game server                               |
| `stats:online`                               | STRING (INCR/DECR)                  | online count                                    | gateway                                   |

---

## 1. Gateway server

### 1.1 Start up

- Register `gateway:node:{NODE_ID}` with a heartbeat every 5 s (TTL 15 s).
- SUBSCRIBE `gw:{NODE_ID}`.
- Build the hash ring from the live game-server list; rebuild it every 1 s if the list changed.

### 1.2 Connect (join)

- Verify the JWT on upgrade. Put `username` in the JWT so connecting needs no DB query.
- Keep the user in memory: `Map<userId, ws>`. A newer socket for the same user replaces the older one.
- `SET presence:{uid} NODE_ID EX 30`; refresh it on every ping.
- `INCR stats:online`.
- If `user:{uid}:state` is `playing:{gid}` → send `RESUME { uid, gid }` to the game's owner (reconnect).

### 1.3 Online count

- Correction to my notes: do NOT publish every join to every user (N users × N joins = N² messages).
- Instead, each gateway runs ONE timer every 5 s: `GET stats:online` → send `ONLINE { count }` to its own sockets.
- No pub/sub is needed for this.

### 1.4 Search (play)

- Run `search_join.lua` (one atomic step):
  - if `user:{uid}:state` exists → return it (already searching or playing)
  - else `SET state searching EX 90`, `ZADD users:pool rating uid`, `ZADD users:joined now uid`
- Reply `MM_SEARCHING`, or `ERROR ALREADY_SEARCHING` / `ERROR ALREADY_IN_GAME`.

### 1.5 Cancel

- Run `search_cancel.lua`: only if state is `searching` → ZREM from both sets + DEL the state key.
- Result 1 → reply `MM_CANCELLED`. Result 0 → do nothing (the match is already on its way).

### 1.6 Answer

- Client sends `ANSWER { gid, qid, answer }`.
- Check that `gid` matches the game this user is in (keep it in memory after MATCH_FOUND).
- `owner = lookup(ring, gid)` → PUBLISH `gs:{owner}` `ANSWER { uid, gid, qid, answer, rxTs }`.

### 1.7 Deliver messages

- On a message from `gw:{NODE_ID}` shaped `{ to: [uid], frame }` → for each uid connected here → `ws.send(frame)`.
- The gateway never changes the frame; it just forwards it.

### 1.8 Disconnect

- Remove from the Map, `DECR stats:online`, delete `presence:{uid}` only if it still holds this NODE_ID.
- If the user was searching → run `search_cancel.lua`.
- If playing → send `LEAVE { uid, gid }` to the game's owner (starts the 10 s grace period).

### 1.9 Protection

- Token bucket per socket: 10 messages/s, burst 20. Drop frames over 2 KB.
- Invalid message → `ERROR BAD_FRAME`.

**Done when:** two tabs on one account → the second gets `ALREADY_SEARCHING`; answers reach the game server; frames from the game server reach the right socket.

---

## 2. Matchmaker server

### 2.1 Leader lock

- Every 1 s: if not leader → `SET lock:matchmaker NODE_ID NX PX 3000`; if leader → renew with a Lua check-and-extend (only if the value is still my NODE_ID).
- Only the leader runs the tick. A second instance waits and takes over within 3 s if the leader dies.

### 2.2 Tick (every 250 ms, leader only)

- Read everyone from `users:joined`, oldest first.
- For each user U not already matched this tick:
  - `window = min(400, 50 + 25 × secondsWaited)`; after 20 s, window = anyone.
  - `ZRANGEBYSCORE users:pool (rating - window) (rating + window)`.
  - Pick the closest rating that is not U and not already taken this tick.
  - Try `claim_pair.lua`; on success → create the room (2.4).

### 2.3 claim_pair.lua (atomic)

- Only if BOTH users' state is `searching`:
  - ZREM both from `users:pool` and `users:joined`
  - SET both states to `playing:{gid}` with TTL 120 s
  - return 1
- Otherwise return 0 and skip (someone cancelled in between).

### 2.4 Create the room

- `gid = uuid`, `seed` from the gid.
- `owner = lookup(ring, gid)` → PUBLISH `gs:{owner}` `CREATE_ROOM { gid, seed, durationMs, players: [{ uid, rating }] }`.

### 2.5 Ghost cleanup

- If a user in `users:joined` has no `user:{uid}:state` key (it expired, or the gateway crashed) → ZREM them from both sets.
- This stops matching people who are no longer there.

### 2.6 Metrics

- On each successful claim, record wait time = now − joinedAt (for p50/p95 later).

**Done when:** 1000 vs 1500 is not matched in the first 14 s; closer players are preferred; two matchmakers running never double-match anyone.

---

## 3. Game server

### 3.1 Start up

- Register `gameserver:node:{NODE_ID}` with a heartbeat every 1 s (TTL 3 s).
- SUBSCRIBE `gs:{NODE_ID}`.
- Start the end-of-game ticker (3.6).

### 3.2 Sending to a player (helper used everywhere below)

- `GET presence:{uid}` → gateway id → PUBLISH `gw:{gatewayId}` `{ to: [uid], frame }`.
- No presence key → the player is offline; skip (they'll get a snapshot on reconnect).

### 3.3 CREATE_ROOM

- game-core: `createRoom({ id: gid, seed, durationMs })`, then `join` for both players.
- Save the snapshot to `room:{gid}`.
- Send each player `MATCH_FOUND` (opponent, endAt), the first `QUESTION` (no answer field), and `STATE`.

### 3.4 ANSWER

- If `qid` is not the player's current question → ignore (stale/duplicate).
- game-core `submitAnswer(gid, uid, answer, now)`:
  - correct → send `ANSWER_RESULT { ok: true }` + next `QUESTION` to the player
  - wrong → send `ANSWER_RESULT { ok: false }`
  - `TOO_FAST` / `GAME_ENDED` → send `ERROR`
- Send `STATE` (both scores) to both players. Save the snapshot.

### 3.5 RESUME and LEAVE

- RESUME → game-core `join` (rejoin keeps the score) → send `MATCH_FOUND` + current `QUESTION` + `STATE` to that player.
- LEAVE → game-core `leave` → tell the opponent (via `STATE`, `connected: false`). The game keeps running on the timer.

### 3.6 End of game (ticker every 250 ms)

- game-core `endExpiredRooms(now)` → for each ended room:
  - get standings (winner or draw)
  - push BullMQ job `persist-game` with `jobId = gid` (so a retry never saves twice)
  - send `GAME_END { outcome, scores }` to both players
  - keep the snapshot for 10 min (for the result page), then `deleteRoom`
- The worker (not the game server) writes Postgres, updates ratings, and clears both `user:{uid}:state` keys.

### 3.7 Snapshot

- After every change: `SET room:{gid} JSON` (pipelined with the sends).
- Used later for crash takeover (Dec 13) and for `GET /games/:id` on page reload.

**Done when:** two browsers play a full 60 s duel; a refresh mid-question resumes the same question; the game ends on time and a `persist-game` job appears in BullMQ.
