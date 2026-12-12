# Crash takeover: leases, epochs, fenced writes, zombie servers

## 1. The problem

Arjun (1500) and Meera (1480) are 30 seconds into a duel on game server `gs-1`. Then `gs-1` dies (out of memory, a kernel panic, a pulled cable).

**With no takeover** (how this codebase worked until recently):
1. The room existed only in `gs-1`'s memory. The `room:{gid}` snapshot in Redis was written on every change, but nothing ever read it back.
2. Gateways keep publishing answers on `gs:gs-1`. Nobody's listening, so they vanish.
3. About 3 s later the ring drops `gs-1` (topic 7) and routes the game to `gs-2`. `gs-2` has never heard of it and replies `GAME_NOT_FOUND`.
4. Nothing ever finishes the game: no `GAME_END`, no save, no rating change. Both players stare at a frozen question.

**The naive fix:** "when the ring says a game is mine, load its snapshot and run it." That breaks in two ways:
- **Ring changes while the owner is alive.** A new server `gs-4` joins and the ring moves about 25% of games to it (topic 13). `gs-4` loads Arjun's game from the snapshot while `gs-1` is still running it. Now two servers run the same game, both accept answers and write snapshots, and the game ends twice with different scores.
- **Zombies.** `gs-1` isn't dead, just frozen for 10 s (a long GC pause or a stalled VM). `gs-2` takes over. Then `gs-1` wakes up, still believing it owns the room, and processes the answers buffered during its freeze. It overwrites `gs-2`'s newer snapshot and sends players old questions. When the game ends, it queues a save with old scores.

## 2. The solution in one paragraph

Each room has a **lease**: a Redis key saying which server owns it (`gs-1:1`), which expires after 5 s unless its owner renews it every 1.5 s. A crashed server can't renew, so its leases expire on their own. Each change of owner gets a higher **epoch** number (1, 2, 3…), stored in its own key. Every snapshot write, *and the frames sent with it*, goes through a **fenced write**: a Lua script that refuses if the stored epoch is higher than the writer's, so an old owner can never overwrite a newer one. Each server keeps a **room index** (a set of the rooms it owns), so when a server leaves the ring, survivors know exactly which rooms to adopt. A server that receives a message for a room it doesn't hold **forwards** it to the live lease holder and takes the room over only if the lease has expired. So a healthy owner keeps its rooms, whatever the ring says.

## 3. How it works here

**Files and functions**

- `packages/redis/src/scripts.ts` → `leaseScripts.create`, `takeover`, `renew`, `release`, `fencedFlush`; `leaseHolder`, `parseLeaseHolder`
- `apps/game-server/src/game-server.ts`:
  - ownership: `createRoom` (lease, epoch 1), `claim`, `restore`, `routeElsewhere` (forwarding), `renewLeases`
  - finding rooms: `onRingChange`, `sweep`, `adopt`, `findOrphans`
  - writes and shutdown: `write` (fenced), `finish` (fence check before saving), `releaseAll` (SIGTERM)
- `apps/game-server/src/sender.ts` → `flush(…, fence)`
- `apps/game-server/src/main.ts` → shutdown: `releaseAll` → `heartbeat.stop` → 2 s drain → `stop`
- `packages/redis/src/ring.ts` → `GameServerRing` `onChange`
- Tests: `packages/tests/redis/lease.test.ts`, `packages/tests/realtime/takeover.test.ts`; the full write-up in `specs/19-crash-takeover-implementation.md`

**Redis keys**

| Key | Value | TTL |
|---|---|---|
| `room:{gid}:lease` | `gs-1:3` (node:epoch) | 5 s, renewed every 1.5 s |
| `room:{gid}:epoch` | highest epoch ever granted | same as the snapshot |
| `gameserver:{node}:rooms` | SET of gids | none (emptied as rooms end or move) |

**Key code: take over and load in one step** (`scripts.ts` → `LEASE_TAKEOVER`):

```lua
local holder = redis.call('GET', KEYS[1])                 -- lease alive?
if holder then return {0, holder, redis.call('PTTL', KEYS[1])} end -- yes: tell caller who & how long
local snap = redis.call('GET', KEYS[3])
if not snap then return {-1} end                          -- nothing to take over
local e = (tonumber(redis.call('GET', KEYS[2])) or 0) + 1 -- next epoch
-- (epoch key gets the snapshot's TTL)
redis.call('SET', KEYS[1], ARGV[1] .. ':' .. e, 'PX', ARGV[2])  -- lease = me:e, 5 s
redis.call('SADD', KEYS[4], ARGV[3])                      -- into my room index
return {1, e, snap}                                       -- won it, here is the state
```

**Key code: the fence** (`FENCED_FLUSH`):

```lua
local stored = tonumber(redis.call('GET', KEYS[1])) or 0
if stored > tonumber(ARGV[1]) then return 0 end  -- a newer owner exists: write NOTHING, send NOTHING
-- else: SET snapshot, refresh the epoch key, PUBLISH every frame
```

**Key code: a message for a room I don't hold** (`game-server.ts` → `handle` and `routeElsewhere`, simplified):

```ts
if (!this.rooms.getRoom(gid)) {
  const claim = await this.claim(gid);            // leaseScripts.takeover
  if (claim.status !== "OWNED") return this.routeElsewhere(msg, claim, attempt);
}
// routeElsewhere: HELD by a live other node → PUBLISH to gs:{holder} with hop+1 (max 2)
//                 nobody received it (holder dead) → retry after the lease's pttl + 50 ms (≤3 times)
```

## 4. Walkthrough: gs-1 dies mid-duel, second by second

```
 Meera      Gateway          gs-1               gs-2                 Redis
   │ ANSWER   │ PUB gs:gs-1    │                  │                     │
   │─────────►│───────────────►│ fencedFlush(e=1) ───────────────────► │ snapshot+frames
   │◄────────────────────── QUESTION #15 ─────────────────────────────── │
   │          │                X t=0 gs-1 dies (lease renewed ≤1.5 s ago)
   │ ANSWER   │ PUB gs:gs-1 → nobody listening: LOST                     │
   │          │                                   │ t≈3 node key gone; ring drops gs-1
   │          │                                   │ SMEMBERS gameserver:gs-1:rooms
   │          │                                   │ takeover → HELD "gs-1:1", ~2 s left
   │ ANSWER   │ PUB gs:gs-2 (ring now says gs-2)  │                     │
   │          │──────────────────────────────────►│ not mine; forward to gs:gs-1 → 0 receivers
   │          │                                   │ → retry after ~2 s  │
   │          │                                   │ t≈5 lease expired   │
   │          │                                   │ takeover → TAKEN epoch 2 + snapshot
   │          │                                   │ rebuild: same seed, endAt, qIndex, scores
   │          │                                   │ fencedFlush(e=2) ──────────────────► │
   │◄──────────────── MATCH_FOUND + QUESTION #15 + STATE (from gs-2) ────────────────────│
   │          │                                   │ replay the delayed ANSWER ─────────► │
   │◄──────────────── ANSWER_RESULT + QUESTION #16 ──────────────────────────────────────│
```

At `endAt`, `gs-2` checks the fence, queues the save (`jobId = gid`), sends `GAME_END` and releases the lease. Meera stalled for about 5 s and may have to retype one answer. The game, the scores and the end time are intact, and the game is saved once.

**The zombie version:** `gs-1` froze instead of dying. At t≈5 `gs-2` took over (epoch 2). At t=10 `gs-1` wakes up and handles a buffered answer, updating its old copy in memory. Its fenced write sees stored epoch 2 > 1, so nothing is written and nothing is sent, and `gs-1` drops the room. If its ticker wakes first and tries to finish the game, `finish` checks the fence *before* queuing the save, so no stale result is queued either. Its lease renewal also fails, since the lease now says `gs-2:2`.

**The new-server version:** `gs-4` joins, and Riya's game now maps to `gs-4` on the ring. `gs-4` gets her answer, `takeover` says HELD by `gs-1:1`, and `gs-1` is alive, so `gs-4` forwards. `gs-1` answers as usual. The room never moves, because the lease decides ownership and the ring is only a routing hint.

## 5. Edge cases and failure modes

- **Two survivors race for one room.** The takeover is one Lua script, so one wins epoch 2, and the other sees a live lease and forwards (tested: "two servers racing for an expired lease: exactly one wins").
- **The game ended during the outage.** `restore` sees `now >= endAt` and finishes at once, with `endedAt` set to the original `endAt` (`restore`). A double finish is harmless: BullMQ dedupes the job id and the worker skips saved games.
- **It ended just before the crash.** The snapshot has `finished`, so the new owner only serves `GAME_END` on reconnect and doesn't finish again.
- **A clean shutdown (deploy).** `releaseAll` deletes the leases (keeping the index), then the heartbeat stops. Survivors take over within about 1 s, and the old server keeps serving and forwarding for 2 s (`main.ts`).
- **A restart with the same node id.** `findOrphans` adopts the rooms in its own index once their old leases expire. It never forwards to itself.
- **A brief pause shorter than takeover.** `renew` re-sets a lapsed lease if the epoch is unchanged (nobody took over), so a short GC pause doesn't drop rooms.
- **A forwarding loop.** `hop` is capped at 2 (`MAX_FORWARD_HOPS`, `packages/validators/src/realtime.ts`).

## 6. Trade-offs

- **A lease with a short expiry.** A dead process can't announce its death, so you need something that runs out by itself. Redis already holds the state, so a key with an expiry plus Lua is the simplest correct tool. ZooKeeper or etcd would add a system to run.
- **5 s expiry.** Longer means a longer stall after a crash. Shorter (say 1 s) means GC pauses and network blips trigger takeovers of healthy servers: needless stalls and resends. At 5 s with a 1.5 s renewal, two renewals can be missed.
- **Correctness doesn't depend on timing.** The epoch fence guarantees one writer at a time even if a lease is misjudged. A false takeover costs a pause, never corrupt data.
- **Forwarding instead of moving rooms.** One extra hop for games the ring moved, until they end (≤60 s), instead of a risky live migration.
- **The cost.** One renewal script per live room every 1.5 s, and more code paths (claim, restore, forward, retry) to test.

## 7. At 10x or 100x scale

- **Renewal load.** At 100k rooms that's about 67k scripts per second. You'd renew per *node* instead: each room's lease points at the node's own liveness key, so there's one renewal per server.
- **Takeover spikes.** A survivor inheriting thousands of rooms takes them all at once. You'd batch the takeover calls (pipeline them) and spread them over a second or two.
- **The ~3 s gap.** The gateway could notice `PUBLISH → 0 receivers` and retry after the ring refreshes, closing most of the gap where answers are lost.
- **Redis Cluster.** Keep a room's keys together with `{gid}` hash tags (`room:{g7}:lease`, `room:{g7}:epoch`) so the scripts stay atomic.

## 8. Interview questions

1. **Why do you need an epoch if you already have a lease?** The lease says who should own the room *now*. The epoch stops an old owner, one that doesn't know it lost the lease, from writing. Without it, a server waking from a pause would overwrite the new owner.
2. **How do survivors find a dead server's rooms?** Each server keeps a Redis set of its room ids. When the ring drops a server, survivors read its set and adopt the rooms the new ring assigns to them, once each lease expires.
3. **What happens when a server joins and the ring moves a live game?** The new ring owner sees the old owner's live lease and forwards the message there. The game stays put; only a dead owner's expired lease lets a room move.
4. **Can a game be saved twice?** The save job's id is the game id, so the queue drops duplicates, and the worker skips games already in Postgres. A zombie is also stopped by the fence before it queues anything.
5. **How do you tell a crashed server from a slow one?** You can't, so the lease expiry decides. The epoch fence makes a wrong guess harmless: the slow one's writes are refused.
6. **What can still be lost?** Answers sent to the dead server in the ~3 s before rings update, and an answer processed but not yet written when it died. That's at most a resend for one player, never the game.
7. **Why do frames go through the fence too, not just the snapshot?** Otherwise a zombie could still send players stale questions or results. Putting the publishes inside the same script means a refused write sends nothing.

## 9. Build it yourself

With ioredis, write three Lua scripts: `takeover(gid, me, leaseMs)` → `{TAKEN, epoch, snapshot}` | `{HELD, holder, pttl}`, `renew(gid, me, epoch)`, and `fencedSet(gid, epoch, value)`. Simulate A and B as plain objects holding `{epoch, state}`.

```ts
test("B takes over after A's lease expires; A (zombie) can't write", async () => {
  await create("g7", "A", 200);                            // lease A:1, 200 ms
  await fencedSet("g7", 1, "A-state-5");
  expect((await takeover("g7", "B", 200)).status).toBe("HELD");
  await sleep(250);                                         // A "crashed": no renewals
  const t = await takeover("g7", "B", 200);
  expect(t).toMatchObject({ status: "TAKEN", epoch: 2, snapshot: "A-state-5" });
  await fencedSet("g7", 2, "B-state-6");
  expect(await fencedSet("g7", 1, "A-zombie-6")).toBe(false); // refused
  expect(await redis.get("room:g7")).toBe("B-state-6");
  expect(await renew("g7", "A", 1)).toBe(false);
});
```

## Known issues

- The gateway ignores `PUBLISH`'s receiver count (`publishToGame` in `gateway-server/src/server.ts`). Answers sent to a game server that just died are silently lost for the roughly 3–4 s before rings drop it.
- A message forwarded to a frozen (not dead) holder sits in that holder's buffer. If the room is taken over meanwhile, the zombie handles the message later and its write is refused, so the message is lost.
- `finish` checks the fence and then queues the save in two separate steps. A zombie could pause exactly between them. That's harmless in practice: such a zombie's scores equal the snapshot the new owner loaded, and no answers count after `endAt`.
- Renewal is one Lua call per live room every 1.5 s (`renewLeases`), which grows linearly with rooms (see section 7).
