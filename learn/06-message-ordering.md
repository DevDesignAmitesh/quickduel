# Message ordering: per-user and per-room serial chains

## 1. The problem

JavaScript runs one thing at a time, but every `await` is a pause where *other* work can run. A handler that awaits Redis is not atomic: two handlers for the same game can interleave.

Riya (1000) is fast. She answers question 4 and, 180 ms later, question 5. Each answer is handled by an async function that:

1. updates the score in memory,
2. `await`s an `MGET` of presence keys (about 1 ms, sometimes 20 ms),
3. publishes `STATE` to both players.

With no ordering, this can happen:

```
t=0    answer#4 starts: score -> 5 correct, awaits MGET (slow, 20 ms)
t=1    answer#5 starts: score -> 6 correct, awaits MGET (fast, 1 ms)
t=2    answer#5 publishes STATE {riya: 6}
t=20   answer#4 publishes STATE {riya: 5}     <-- arrives last
```

Kabir (1030) now sees Riya at **5**, not 6. Her own screen might show question 6, then a stale `QUESTION` for 5.

The same thing happens in the gateway. Kabir refreshes the page: his old socket's close handler sends `LEAVE`, and his new socket's open handler sends `RESUME`. If the `RESUME` path's awaits finish first, the game server gets `RESUME` then `LEAVE`, and marks Kabir **disconnected** while he's sitting there playing.

## 2. The solution in one paragraph

Each process keeps a **serial chain** (a queue made of promises) per key: per **user** in the gateway, per **room** in the game server. A new piece of work is attached with `.then()` to the end of the previous work for that key, so it starts only after the previous one finished. Different keys still run in parallel: Riya's game never waits for Meera's. Errors are caught inside the chain so one failure doesn't block everything after it, and a key's entry is removed when its queue is empty.

## 3. How it works here

**Files and functions**

- `apps/gateway-server/src/server.ts` → `serial(userId, label, fn)`, used by `onRawMessage` (every client message), `onConnection` (connect), and `ws.on("close")` (disconnect)
- `apps/game-server/src/game-server.ts` → `serial(gid, label, fn)`, used by `handle` (every bus message), `tick` (finishing a game), `renewLeases` and `adopt` (crash takeover)

**State:** an in-memory `Map<key, Promise<void>>` in each process. Nothing in Redis.

**Key code** (identical shape in both files; this is the game server's):

```ts
private serial(gid: string, label: string, fn: () => Promise<void>): Promise<void> {
  const prev = this.chains.get(gid) ?? Promise.resolve();   // the tail of this room's queue
  const next = prev
    .then(fn)                                               // start only after prev settled
    .catch((err) => console.error(`[game-server] ${label} ${gid} failed:`, err)); // never reject
  this.chains.set(gid, next);                                // we are the new tail
  next.then(() => {
    if (this.chains.get(gid) === next) this.chains.delete(gid); // last one out: free memory
  });
  return next;
}
```

Why each line matters:

- `prev.then(fn)`: `fn` isn't called until `prev` has finished, including all of `prev`'s awaits.
- `.catch(...)`: if `fn` throws, `next` still resolves, so the next item in the queue still runs. Without it, one failed handler would leave a rejected promise that skips everything chained after it.
- the cleanup check: only delete the map entry if nobody queued after us. Otherwise we'd drop a newer tail.

**Where order matters, end to end:**

```
Kabir's browser ─► gateway: serial(kabir)   close → LEAVE   then  open → RESUME
                         │  publishes on one Redis connection (pub/sub keeps order per connection)
                         ▼
game server: serial(gid)  LEAVE handled, then RESUME handled  →  frames flushed in order
```

## 4. Walkthrough: Kabir refreshes mid-question

1. The browser unloads, and the old socket closes on `gw-1`. The `close` event queues `serial(kabir, "disconnect", onClose)`.
2. 300 ms later the new socket connects to `gw-1`, and `onConnection` queues `serial(kabir, "connect", onOpen)` behind the disconnect.
3. `onClose` runs: `delIfEquals(presence:kabir, "gw-1")` returns `1` (it was ours), it reads `user:kabir:state = playing:{gid}`, and publishes `LEAVE` on `gs:gs-1`.
4. Only now does `onOpen` run: it sets presence and publishes `RESUME`. On Redis, `LEAVE` was published before `RESUME`, on the same connection.
5. The game server queues both on `serial(gid)`. `leave` marks `connected: false` and writes `STATE`; then `resume` marks `connected: true` and sends `MATCH_FOUND` + `QUESTION` + `STATE`.
6. Riya's screen flickers "Kabir disconnected" for a moment and ends on "connected". The final state is correct.

Without the gateway chain, step 4 could run before step 3 finished, and Kabir would end up marked disconnected.

## 5. Edge cases and failure modes

- **A handler throws.** It's logged with its label and key, and the next item runs (the `.catch` in `serial`).
- **A slow Redis call.** The room's queue waits. The shared Redis client has `commandTimeout: 500` ms (`packages/redis/src/client.ts`), so a stuck call rejects after half a second instead of blocking the room forever.
- **Different rooms.** They're fully parallel: `chains` is keyed by `gid`. One slow game doesn't slow the others.
- **The ticker and an answer for the same room.** `tick` doesn't finish a game directly; it queues `serial(room.id, "finish", ...)`, so a game can't end in the middle of an answer's flush (`game-server.ts` → `tick`).
- **Crash-takeover retries.** A message retried later (`later(... handle(msg, attempt + 1))`) re-enters the room's chain, so it's still ordered with everything else for that room.
- **Messages from two different users.** There's no global order between Riya's and Kabir's answers. The room chain processes them in the order the game server *received* them, which is the fair order.

## 6. Trade-offs

- **In-process promise chains instead of locks in Redis.** There's no network cost and no deadlocks. This works because exactly one process owns each room (topics 13 and 18) and each user's socket lives on one gateway. If two processes could handle the same room, you'd need a distributed lock instead.
- **Per-key queues instead of one global queue.** Rooms stay parallel. A queue per key costs a map entry, which is freed when empty.
- **Head-of-line blocking.** A slow message for a room delays every later message for that room (both players). That's acceptable for a duel; it's the price of correct order.
- **Order across processes depends on Redis pub/sub** delivering messages from one connection in order. Redis does that, but it's an assumption worth stating.

## 7. At 10x or 100x scale

The chains cost nothing per message. What changes at scale is the risk of breaking the single-owner assumption: forwarded messages during crash takeover (topic 18) take a different path (gateway → B → A), so they can arrive out of order with direct ones. If strict order ever mattered more, you'd add a per-user sequence number to each message and have the game server drop or reorder by it.

## 8. Interview questions

1. **Node is single-threaded, so why do you need ordering at all?** Every `await` gives up control, so two async handlers for the same game can interleave their steps. The last one to finish its await wins, which can mean stale frames go out last.
2. **How does your serial chain work?** It keeps a map from key to the last promise and chains each new task with `.then()`, so tasks for the same key run one after another. A `.catch` keeps the chain alive after an error, and the entry is deleted when the queue empties.
3. **Why per room and per user, not one global queue?** A global queue would make every game wait for every other game. Per-key queues give order where it matters and parallelism everywhere else.
4. **What bug did the gateway chain prevent?** On a fast refresh, the old socket's `LEAVE` could arrive after the new socket's `RESUME`, marking a connected player as disconnected. Queuing close and connect per user keeps them in order.
5. **Why does the ticker go through the room chain to end a game?** So the game can't be finished halfway through an answer being processed and flushed. The finish runs after any answer already in the queue.
6. **When would this design stop being enough?** When more than one process can handle the same key. In-process chains then don't help, and you need a distributed lock or sequence numbers.

## 9. Build it yourself

Write `serialByKey()` returning `run(key, fn)`. Prove ordering with fake async work of random delays.

```ts
import { expect, test } from "bun:test";
import { serialByKey } from "./serial";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
test("same key runs in order, errors don't block, keys run in parallel", async () => {
  const run = serialByKey(); const log: string[] = [];
  const a1 = run("room", async () => { await sleep(30); log.push("a1"); });
  const a2 = run("room", async () => { throw new Error("boom"); });
  const a3 = run("room", async () => { await sleep(1); log.push("a3"); });
  const b1 = run("other", async () => { await sleep(5); log.push("b1"); });
  await Promise.all([a1, a2, a3, b1]);
  expect(log).toEqual(["b1", "a1", "a3"]); // b1 didn't wait for room; a3 ran after a1
});
```

## Known issues

- A message forwarded between game servers during a takeover (topic 18) travels a different path from messages sent directly. Order between the two isn't guaranteed. It's harmless in practice (a stale `qid` is ignored), but it's a gap in the ordering guarantee.
