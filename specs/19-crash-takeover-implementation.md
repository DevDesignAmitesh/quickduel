# 19 — crash takeover implementation

Implements `18-crash-takeover-spec.md`. A game server that dies mid-game no longer loses its duels: a survivor rebuilds each room from its `room:{gid}` snapshot and the duel continues. Players stall for at most about 5 s. Leases decide who owns a room, and an epoch fence stops a server that lost a room from writing to it.

## Run

No new commands. Run two or more game servers to get takeover:

```bash
bun run db:up
NODE_ID=gs-1 bun run gameserver:dev
NODE_ID=gs-2 bun run gameserver:dev
```

To try it, start a duel, `kill -9` the game server that logged `room …`, and the other one logs `took over room … (epoch 2)` within about 5 s. With Ctrl-C (SIGINT) or SIGTERM instead, the takeover happens within about 1 s.

## Layout

```
packages/redis/src
  keys.ts      + rtKeys.roomLease / roomEpoch, gameServerKeys.rooms, rtTtl.leaseMs (5000) / leaseRenewMs (1500)
  scripts.ts   + leaseScripts: create, takeover, renew, release, fencedFlush; leaseHolder / parseLeaseHolder
  ring.ts      GameServerRing(redis, intervalMs, { filter, onChange }); .nodes, .onChange(fn), .accepts(id)
  registry.ts  + Heartbeat.halt() (stop beating, leave the key to expire = a crash, for tests)
packages/game-core/src
  rooms.ts     constructor public; + restoreRoom(room) (null fastestAnswerMs -> Infinity)
  players.ts   constructor public (takes its own RoomManager)
packages/validators/src/realtime.ts   + optional `hop` (0..MAX_FORWARD_HOPS = 2) on ANSWER / RESUME / LEAVE
apps/game-server/src
  sender.ts       flush(redis, out, snapshot?, fence?) -> boolean; with a fence everything goes through fencedFlush
  game-server.ts  leases, fenced writes, claim/restore, forwarding, renewals, dead-node sweep, releaseAll()
  main.ts         creates the GameServerRing; SIGTERM = releaseAll -> heartbeat.stop -> 2 s drain -> stop
packages/tests
  redis/lease.test.ts         the five scripts against a real redis
  realtime/takeover.test.ts   two GameServers in one process: crash, zombie, forwarding, clean shutdown
```

## Redis keys

| Key | Value | TTL | Written by |
|---|---|---|---|
| `room:{gid}:lease` | `{nodeId}:{epoch}` | PX 5000, renewed every 1.5 s | create / takeover / renew; deleted by release |
| `room:{gid}:epoch` | highest epoch ever granted | same as `room:{gid}` | create (1), takeover (+1), every fenced snapshot write |
| `gameserver:{nodeId}:rooms` | SET of gids | none | added on create / takeover; removed when the room ends or another node takes it over |

The epoch lives in its own key because the lease disappears when its owner dies, and the next owner still needs the number to add 1 to. The snapshot (`room:{gid}`) now also stores `epoch`, `owner`, and, once the game has ended, `finished: { standings, endedAt }`.

## Scripts (all atomic)

- **`create`**
  - Refused if `room:{gid}:epoch` already exists. That means a duplicate CREATE_ROOM, or a room someone already took over.
  - Otherwise: epoch = 1, lease = `me:1`, add the gid to my index.
- **`takeover`**
  - A live lease returns `HELD {holder, pttlMs}`.
  - No snapshot returns `NO_SNAPSHOT`.
  - Otherwise: epoch + 1, the epoch key's TTL copied from the snapshot's, lease = `me:e`, add the gid to my index, and return `TAKEN {epoch, snapshot}`.
  - Acquiring and loading happen in one step, so nothing can change between them.
- **`renew`**
  - If the lease is still `me:e`: PEXPIRE.
  - If the lease is gone but the epoch is still `e`: set it again. This covers a GC pause that outlived the lease while nobody took over.
  - Otherwise: 0, and the room is dropped.
- **`release`**
  - Deletes the lease only if it is still `me:e`.
  - Optionally removes the gid from the index.
- **`fencedFlush`**
  - If the stored epoch is greater than mine: return 0, with nothing written and nothing published.
  - Otherwise: SET the snapshot, set the epoch key with the snapshot's TTL, then PUBLISH every DELIVER.
  - Frames go out in the same script as the check, so a zombie can't even send stale frames.
  - With no snapshot and no frames it is just a fence check.

## Game server behaviour

- **CREATE_ROOM:** `create` first. If it is refused, the message is ignored. All snapshot writes (create, answer, resume, leave, finish) go through `fencedFlush` with the room's epoch. A refused write drops the room from memory ("a newer owner exists"). Error frames that carry no snapshot still use a plain pipeline.
- **Renewal:** every 1.5 s, `renew` runs for every LIVE room. A room whose renewal is refused is dropped. The same timer re-sweeps dead nodes while any are pending.
- **finish():**
  1. Fence check first (a zombie never queues stale scores).
  2. Persist job (`jobId = gid`).
  3. Fenced write of the ENDED snapshot with GAME_END.
  4. `release` and remove from the index.

  The room stays in memory for reconnects, as before, but without a lease.
- **Message for a room not in memory** (ANSWER / RESUME / LEAVE), handled in the room's serial chain:
  - **`TAKEN`:** the room is restored, then the message is handled.
  - **`HELD` by another node:** forward it to `gs:{holder}` with `hop + 1`. If anyone received it, stop there. This is how a healthy owner keeps a room the ring moved away from it.
  - **Nobody received it** (the holder is dead), or the holder is an earlier run of this node id: retry after `pttl + 50 ms`, up to 3 times.
  - **`NO_SNAPSHOT`:** GAME_NOT_FOUND, as before.
- **restore():**
  1. Remove the gid from the old owner's index.
  2. Rebuild the room with `restoreRoom`: same seed, endAt, per-player qIndex, scores, attempts, `connected`. `meta` is rebuilt as well (ratings, usernames, duration, startedAt).
  3. Then one of:
     - **Snapshot has `finished`:** keep it as finished and release the lease (the persist job was queued before that snapshot was written).
     - **endAt has passed:** `finish()` right away, with endedAt = the original endAt.
     - **Otherwise:** reset every `qStartedAt` to now (the stall doesn't count as answer time), do a fenced write of the snapshot, and send each player MATCH_FOUND + their current QUESTION + STATE.
- **Dead-node sweep:**
  - `ring.onChange(prev, next)` puts the nodes that left into `deadNodes`.
  - For each, SMEMBERS `gameserver:{node}:rooms`. Every gid the new ring maps to this node is adopted: `takeover`, and while the lease is still held by the dead node, a retry after its pttl (up to 5 times).
  - A node is forgotten once its index is empty or it is back in the ring.
  - On start, the server also adopts the rooms in its own index (an earlier run with the same id) and treats registered-but-silent nodes as dead (they died before it was watching).
- **Clean shutdown:**
  1. `releaseAll()` stops renewals and deletes every live lease, keeping the index entries.
  2. `heartbeat.stop()` takes the node out of the ring at once, so survivors' rings react within 1 s and take the rooms over with no lease left to wait for.
  3. A 2 s drain while still subscribed: writes stay fenced, and a room taken over in the meantime is forwarded to its new owner.
  4. `stop()`.

The gateway and matchmaker are unchanged. The gateway still routes by `ring.lookup(gid)`, and the matchmaker still re-queues a CREATE_ROOM that nobody receives. The client already accepts a repeat MATCH_FOUND for the same game (it keeps the question and players), so a takeover looks like a reconnect to it.

## Timeline (A crashes, B is the new ring owner)

```
t0        A: last answer -> fencedFlush(epoch 1) -> snapshot + frames
t0..1.5   lease last renewed (5 s TTL)                         A dies
~t0+3     gameserver:node:A expires; B's ring (1 s refresh) drops A -> sweep
          B: SMEMBERS gameserver:A:rooms -> takeover -> HELD "A:1", pttl ~2 s -> retry later
          messages the gateway now sends to B: forward to gs:A reaches nobody -> retried after pttl
<=t0+5    lease gone -> takeover -> TAKEN epoch 2 + snapshot -> restore -> MATCH_FOUND/QUESTION/STATE
endAt     B: fence check -> persist (jobId = gid) -> GAME_END -> release
```

## Decisions / differences from the spec

- **Separate epoch key** next to the lease (the lease alone loses the epoch when it expires). The fence compares against it, not against the lease, so a lease that lapsed with nobody taking over doesn't make the owner's writes fail.
- **The fence also covers frames.** The spec asked for a fenced snapshot write. Putting the PUBLISHes in the same script means a zombie's ANSWER_RESULT / QUESTION never reach players either.
- **Fence check before `persist.add`** in finish. Otherwise a zombie whose ticker wakes past endAt could queue its stale scores first and win the jobId race.
- **Ended rooms give their lease back and leave the index** (requirement 2). The ENDED snapshot carries `finished`, so a node that later "takes over" an ended room (a RESUME routed to it) just serves GAME_END and never finishes the game again.
- **Forwarding lives in the game server**, not the gateway. `hop` caps it at 2, so two servers can't bounce a message between them.
- **Messages during the outage are delayed, not lost**, once they reach a survivor: retried after the old lease's pttl.
- **Two `GameServer`s in one process** needed their own game-core state, so the `RoomManager` / `PlayerManager` constructors are public now. `getInstance()` is unchanged, and production still uses one per process.
- **`GameServer.stop()` does not release leases** (it acts like a crash). `releaseAll()` is the clean path, and main.ts calls it on SIGTERM/SIGINT.

## What can still be lost

Messages the gateway publishes to `gs:A` after A died but before the rings drop A (up to about 3 s heartbeat TTL + 1 s refresh) go to a channel nobody listens on (PUBLISH → 0). The gateway doesn't check the count. Those answers are dropped, and the re-sent QUESTION after the takeover gets the player moving again. Frames A had computed but not yet flushed when it died are lost too. Their effect on the room was never written, so the new owner simply doesn't have it.

## Verified

- `bun test` (packages/tests): 170 pass, 0 fail, including the 13 new lease tests and the 4 takeover tests:
  - **crash:** B takes over in under 6.5 s. Same question index, scores and endAt. A further answer works. GAME_END arrives at or after the original endAt. Exactly one persist job.
  - **zombie answer and zombie finish:** refused, A drops the room, B's snapshot is byte-identical, nothing reached the players, no stale job.
  - **forwarding:** an ANSWER that reaches B is answered by the live owner A, and the lease stays `A:1`.
  - **clean shutdown:** B takes over in under 2.5 s.
- `tsc --noEmit` passes for the game server, gateway, matchmaker, worker, game-core and tests.

## Learnings

- Lua `GET` on a missing key returns `false`, not `nil`. `not v` handles both; `v == nil` would not.
- Frames in tests arrive over pub/sub after `handle()` resolves. Wait for them, don't read them right away.

## Not done / next

- The gateway could notice `PUBLISH → 0` and retry once after the ring refreshes. That would close most of the ~3 s gap above.
- Takeover reads each dead node's index in full. At thousands of rooms per node, batch the `takeover` calls (pipeline) and spread them over a second or two so the survivor doesn't spike.
