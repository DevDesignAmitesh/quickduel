# Consistent hashing: routing a game to its owning game server

## 1. The problem

Each live duel runs in the memory of exactly one game server. When Riya (1000) answers, her gateway must send the answer to *that* server. When the matchmaker creates a duel, it must pick a server. Both must agree, without asking each other, and still agree as servers come and go.

**Naive 1: a lookup table in Redis.** `game:g7 → gs-2`. It works, but every answer needs an extra Redis read, and the table must be cleaned up and kept correct through crashes.

**Naive 2: modulo hashing.** `server = servers[hash(gameId) % servers.length]`. With 3 servers, g7 → `hash % 3 = 1` → `gs-2`. No lookup needed: everyone computes the same answer. Now you add a 4th server for the evening rush:

- `hash % 4` gives a different answer for most games. Measured on this codebase's ids: going from 3 to 4 servers changes the owner of **75%** of all games (7,498 of 10,000).
- Every one of those games is live on its old server, but answers now go to a new server that has never heard of them. Three-quarters of all duels break at once.

## 2. The solution in one paragraph

**Consistent hashing** puts servers and games on the same circle of numbers (a "ring", here 0 to 2³²−1). Each server is placed at many points on the ring. A game belongs to the first server point found clockwise from the game's own hash. Adding a server only claims the stretches of the ring just before its new points, so only about **1/N** of games change owner: measured here, 22.7% when going from 3 to 4. Every process builds the same ring from the same sorted list of live servers, so they all agree without talking to each other.

## 3. How it works here

**Files and functions**

- `packages/redis/src/ring.ts`:
  - `hash32` (the first 4 bytes of an MD5 hash as an unsigned 32-bit number)
  - `HashRing` (constructor builds the points; `lookup(key)` finds the owner)
  - `GameServerRing` (keeps a `HashRing` of the live game servers and rebuilds it every 1 s, only if the list changed)
- Who uses it:
  - `apps/gateway-server/src/server.ts` → `publishToGame` (routes ANSWER / RESUME / LEAVE)
  - `apps/matchmaker/src/matchmaker.ts` → `createRoom` (picks the server for CREATE_ROOM)
  - `apps/game-server/src/game-server.ts` → `sweep` (crash takeover: "which of the dead node's rooms are mine now?", topic 18)
- Where the server list comes from: `liveNodeIds(gameserver:nodes, gameserver:node:{id})` (topic 7)

**Key code** (`ring.ts`):

```ts
const VIRTUAL_NODES = 128;                       // points per server on the ring

function hash32(value: string): number {
  return createHash("md5").update(value).digest().readUInt32BE(0); // 0 .. 2^32-1
}

export class HashRing {
  constructor(nodeIds: readonly string[]) {
    this.nodes = [...new Set(nodeIds)].sort();   // same input on every process → same ring
    for (const nodeId of this.nodes)
      for (let i = 0; i < VIRTUAL_NODES; i++)
        this.points.push({ hash: hash32(`${nodeId}#${i}`), nodeId }); // "gs-2#0" … "gs-2#127"
    this.points.sort((a, b) => a.hash - b.hash || a.nodeId.localeCompare(b.nodeId));
  }

  lookup(key: string): string | null {
    if (this.points.length === 0) return null;   // no live servers
    const h = hash32(key);
    let lo = 0, hi = this.points.length;
    while (lo < hi) {                            // binary search: first point with hash >= h
      const mid = (lo + hi) >>> 1;
      if (this.points[mid]!.hash < h) lo = mid + 1; else hi = mid;
    }
    return this.points[lo % this.points.length]!.nodeId; // past the last point → wrap to the first
  }
}
```

**Why virtual nodes (128 per server).** With one point per server, the gaps between points are random and very uneven: one server could own 60% of the ring. Many points per server average the gaps out. Measured with 3 servers and 10,000 game ids: 3,784 / 3,152 / 3,064, so the busiest server has about 13% more than an equal share.

**The ring:**

```
                    0 / 2^32
               gs-1#5 •   • gs-3#90
         gs-2#17 •             • gs-1#33
                 •   hash("g7") → walk clockwise → first point: gs-2#40 → owner gs-2
        gs-3#2 •                 • gs-2#40
               gs-1#71 •   • gs-3#12
   adding gs-4: its 128 points each take over only the arc just before them
```

## 4. Walkthrough: gs-4 joins during the evening rush

1. 3 servers, 1,200 live duels, about 400 each. Riya vs Kabir is game g7 on `gs-2`.
2. `gs-4` starts. It subscribes to `gs:gs-4`, *then* starts its heartbeat (`game-server/src/main.ts`: subscribe before announcing itself, so no `CREATE_ROOM` is published to a channel nobody listens on).
3. Within 1 s, every `GameServerRing.refresh` (in the gateways, the matchmaker and the game servers) sees `[gs-1, gs-2, gs-3, gs-4]` and builds the same new ring.
4. About 22–25% of game ids now map to `gs-4`, roughly 280 of the 1,200 live duels. The other ~920 keep their owner.
5. Say g7 is one of the moved games. Riya's next answer goes to `gs-4`, which doesn't hold g7. Before crash takeover, that answer got `GAME_NOT_FOUND`. Now `gs-4` checks g7's lease, sees `gs-2` holds it, and **forwards** the answer to `gs-2`. The healthy owner keeps the game (topic 18).
6. New duels created from now on are spread across all 4 servers. The moved-but-forwarded games end within 60 s, so the extra hop disappears on its own.

## 5. Edge cases and failure modes

- **No live servers.** `lookup` returns `null`. The gateway replies `NO_GAME_SERVER`, and the matchmaker doesn't claim pairs (`router.size === 0`).
- **Processes see the change at different times.** Each refreshes on its own 1 s timer, so for up to a second the gateway and the matchmaker may disagree about who owns a new game id. Forwarding by lease covers messages that land on the "wrong" server.
- **The same list in a different order.** `HashRing` removes duplicates and sorts the ids, and ties between equal point hashes are broken by node id, so the ring is identical everywhere.
- **A server crashes.** Its points disappear and its games map to the neighbouring points, spread across the survivors because each server has 128 points, not one. This is how crash takeover decides which survivor adopts which room.
- **The ring is rebuilt only on change.** `refresh` compares `ids.join(",")` with the current ring, so a stable cluster doesn't rebuild 128 × N points every second.

## 6. Trade-offs

- **Computed routing instead of a lookup table.** No extra read per message and nothing to clean up. The cost: the owner of a game is decided by a formula, so when the formula's input (the server list) changes, the ring and the actual owner can disagree. That's why crash takeover adds leases and forwarding.
- **MD5.** It's not used for security here, only for spreading values evenly, and it's in Node's standard library. Faster non-cryptographic hashes (murmur, xxHash) would also work.
- **128 virtual nodes.** That's 128 × N points to sort on each change (trivial) for about ±13% balance. More points give better balance at a little more memory.
- **Alternatives.** *Rendezvous hashing* (each key picks the server with the highest `hash(key, server)`) is simpler and balanced but costs O(N) per lookup. *Jump consistent hash* is tiny and fast but needs servers numbered 0..N−1, which doesn't fit named nodes coming and going.

## 7. At 10x or 100x scale

- **Lookup cost.** Lookups are O(log(128 × N)), which is nothing. With 100 servers, 12,800 points.
- **Uneven load.** Some games or servers will run hot. You'd weight servers (more points for bigger machines) or add bounded-load consistent hashing (skip a server that's already over 1.25× the average).
- **Large ring changes.** A rolling deploy changes the ring many times in a row. You'd drain servers gracefully (the SIGTERM handover, topic 18) so that ring changes don't cause stalls.

## 8. Interview questions

1. **Why not `hash(gameId) % N`?** Changing N remaps almost every key: about 75% of games when going from 3 to 4 servers. Every moved live game would be routed to a server that doesn't have it.
2. **How does consistent hashing limit movement?** Keys and servers share a ring, and a key belongs to the next server point clockwise. A new server only takes over the arcs just before its points, so only about 1/N of keys move.
3. **What are virtual nodes for?** One point per server leaves uneven gaps and unbalanced load. Placing each server at 128 points evens out the share each one owns.
4. **How do all processes agree on the owner without talking?** They build the ring from the same sorted list of live servers read from Redis heartbeats. The same input gives the same ring and the same answer for every game.
5. **What happens to a live game when the ring moves it?** The new ring owner doesn't hold it. It checks the room's lease and forwards the message to the live owner, so the game stays where it is until it ends.
6. **What would you use instead and why?** Rendezvous hashing is simpler with no ring at all, but costs O(N) per lookup. At this scale either works; the ring was chosen for O(log N) lookups and familiarity.

## 9. Build it yourself

Write `class Ring { constructor(nodes: string[], vnodes = 128); lookup(key: string): string }` with MD5 and binary search, plus a `modulo(nodes, key)` function for comparison.

```ts
import { expect, test } from "bun:test";
import { Ring, modulo } from "./ring";
test("adding a 4th node moves ~1/4 of keys, modulo moves ~3/4", () => {
  const keys = Array.from({ length: 10_000 }, (_, i) => `game-${i}`);
  const r3 = new Ring(["a", "b", "c"]), r4 = new Ring(["a", "b", "c", "d"]);
  const moved = keys.filter((k) => r3.lookup(k) !== r4.lookup(k)).length / keys.length;
  const modMoved = keys.filter((k) => modulo(["a","b","c"], k) !== modulo(["a","b","c","d"], k)).length / keys.length;
  expect(moved).toBeGreaterThan(0.18); expect(moved).toBeLessThan(0.32);
  expect(modMoved).toBeGreaterThan(0.6);
  expect(new Ring(["c", "a", "b"]).lookup("x")).toBe(r3.lookup("x")); // order-independent
});
```

## Known issues

- With 128 virtual nodes the split isn't even. With 3 servers, one owns about 38% of games instead of 33% (measured: 3,784 / 3,152 / 3,064 of 10,000). Load isn't weighted by machine size or current room count.
