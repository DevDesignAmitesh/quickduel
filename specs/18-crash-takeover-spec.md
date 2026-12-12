# 18 — Crash takeover for game servers (spec)

## Context
Read these first so you build on what exists:
- `apps/game-server/src/game-server.ts`: rooms, `snapshot()`, `flush()`, the end-of-game ticker
- `apps/game-server/src/sender.ts`: how frames reach players
- `packages/redis/src/ring.ts`: `HashRing` / `GameServerRing`
- `packages/redis/src/registry.ts`: node heartbeats
- `packages/redis/src/scripts.ts`: existing Lua scripts
- `packages/game-core`: `RoomManager` / `PlayerManager`
- `apps/gateway-server/src/server.ts`: `publishToGame`, which routes by `ring.lookup(gid)`
- `specs/13-realtime-servers-spec.md`: the overall design

Today every change to a room is saved to Redis, but if a game server dies, its live games are lost.

## Goal
When a game server dies mid-game, another game server takes over its rooms from the Redis copy and the duel continues. Players may stall for a few seconds, but no game is lost, no game ends up with two owners, and no game is saved twice.

## Requirements
1. **Ownership lock (lease):** each live room has a Redis key holding `nodeId` + an `epoch` number, with a short expiry (~5 s) renewed by its owner every ~1.5 s. Creating a room acquires it with epoch 1.
2. **Room index per node:** keep a Redis set of the room ids each game server owns, so a survivor can find a dead node's rooms without scanning all keys. Add or remove ids when rooms are created or ended.
3. **Fenced writes:** the snapshot write must go through a Lua script that refuses to write if the stored epoch is higher than the writer's. A paused "zombie" server that wakes up must not overwrite the new owner's state; on refusal it must drop the room from memory.
4. **Detecting a dead node:** survivors notice when a game server's heartbeat key expires (the ring already refreshes every 1 s; reuse that). For each room of the dead node that the new ring assigns to *this* server: acquire the lease atomically with `epoch + 1`, load the snapshot, rebuild the room in `game-core` (same seed, same end time, same per-player question index and scores), re-arm it in the ticker, and send each player the current question and state again.
5. **Ring changes while the old owner is alive:** adding a game server moves ~1/N of games on the ring even though their owner is fine. If a server receives a message for a room it doesn't hold: forward it to the current lease holder if that lease is alive; take the room over only if the lease has expired. Live rooms must never move away from a healthy owner.
6. **Games that ended during the outage:** if the end time has already passed when taking over, finish the game right away (persist job + game-over frames). The persist job already uses `jobId = gameId`, so a double finish must stay harmless; keep it that way.
7. **Clean shutdown:** on SIGTERM, a game server releases its leases so others take over at once instead of waiting for expiry.
8. **Don't break:** reconnect/resume, the matchmaker's re-queue when CREATE_ROOM reaches no server, and the existing tests.

## Tests
- Unit tests for the lease and fenced-write Lua scripts: acquire, renew, expiry, an epoch conflict refused.
- An in-process test with two `GameServer` instances on a real Redis: start a duel on A, stop A without cleanup (simulate a crash), and assert that B takes over within ~5 s, the duel continues with the same question and scores, it ends on the original end time, and exactly one persist job exists.
- A test that a zombie A (resumed after B took over) can't overwrite B's snapshot.

## Process
1. First show a short plan: the files to change, the new Redis keys and Lua scripts, and the takeover sequence. Wait for an OK.
2. Then implement, run the full test suite, and fix anything that breaks.
3. Write the implementation spec (`specs/19-crash-takeover-implementation.md`) in the same style as the existing specs.

## Explain it (important)
When done, explain the architecture so it's understood, not just what code changed. Plain words, no fluff:
1. **The problem:** what exactly is lost today when a game server dies, step by step.
2. **The pieces:** lease, epoch, room index, fenced write. One short paragraph each, saying what it is and why it's needed.
3. **A failure timeline:** what happens second by second when game server A dies mid-duel, from the last answer A handled to player B seeing the next question from the new owner. Include an ASCII sequence diagram (gateway, game server A, game server B, Redis, players).
4. **The zombie case:** A freezes for 10 s, B takes over, then A wakes up. Walk through why A can't corrupt the game.
5. **The "new server joins" case:** why a healthy owner keeps its rooms even though the ring changed.
6. **What can still be lost:** at most which messages, and why that's acceptable for a 60-second duel.
7. **Trade-offs:** why a lease with a short expiry and not something else, what the 5 s expiry costs (stall time) versus a shorter one (false takeovers), and what to change at a much bigger scale.
8. **Interview questions:** 5 questions someone might ask about this design, each with a one-line answer.
