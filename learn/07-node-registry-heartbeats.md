# Node registry and heartbeats

## 1. The problem

There are several game servers (`gs-1`, `gs-2`, `gs-3`) and several gateways. The matchmaker must pick a *live* game server for each new duel, and a gateway must know which game server owns Meera's (1480) game.

Naive approaches:

- **A hard-coded list in `.env`**: `GAME_SERVERS=gs-1,gs-2,gs-3`. Adding `gs-4` means changing config and restarting everything. Worse, when `gs-2` crashes, the list still says it's there. The matchmaker keeps sending a third of all new duels to a dead server, and Arjun (1500) waits forever for a match that never starts.
- **Ask each server "are you alive?" over HTTP.** Every process pings every other process: with 10 processes that's 90 checks every few seconds, and you still need a list of whom to ask.
- **A server announces itself once at startup, in a Redis set.** It works until it crashes, because a crashed process can't remove itself. The set says `gs-2` forever.

The core difficulty: **a dead process can't tell you it died.** You need something that disappears on its own unless the process keeps saying "I'm still here".

## 2. The solution in one paragraph

Each server runs a **heartbeat**: every interval it writes a **node key** in Redis (`gameserver:node:gs-2`) with a short **TTL** (time to live: Redis deletes the key automatically when it runs out), and adds its id to a **set** of known nodes (`gameserver:nodes`). Anyone who wants the live list reads the set and keeps only the ids whose node key still exists. A healthy server refreshes its key long before it expires. A crashed server stops refreshing, and its key vanishes within one TTL. On a clean shutdown the server deletes its key at once.

## 3. How it works here

**Files and functions**

- `packages/redis/src/registry.ts` → `Heartbeat.start`, `beat`, `stop` (clean: deletes), `halt` (stops beating without deleting: a crash, for tests); `liveNodeIds`, `nodeRecords`, `sumNodeField`
- `packages/redis/src/keys.ts` → `gatewayKeys`, `gatewayTtl` (TTL 15 s, beat 5 s); `gameServerKeys`, `gameServerTtl` (TTL 3 s, beat 1 s)
- Who beats:
  - `apps/game-server/src/main.ts` (records `{rooms}`)
  - `apps/gateway-server/src/registry.ts` → `NodeRegistry` (records `{port, connections, users}`)
- Who reads:
  - `packages/redis/src/ring.ts` → `GameServerRing.refresh` (every 1 s)
  - `apps/gateway-server/src/server.ts` → `broadcastOnline` (topic 8)

The matchmaker and the worker don't register. The matchmaker coordinates with a leader lock instead (topic 12), and workers just pull jobs from the queue.

**Redis keys**

| Key | Type | TTL |
|---|---|---|
| `gameserver:node:{id}` | JSON `{nodeId, pid, startedAt, lastSeen, rooms}` | 3 s |
| `gameserver:nodes` | SET of ids | none |
| `gateway:node:{id}` | JSON `{…, port, connections, users[]}` | 15 s |
| `gateway:nodes` | SET of ids | none |

**Key code** (`registry.ts`):

```ts
private async beat(): Promise<void> {
  const record = { nodeId, pid: process.pid, startedAt: this.startedAt,
                   lastSeen: Date.now(), ...this.opts.record?.() }; // e.g. live connection count
  await this.redis.multi()
    .set(this.opts.key, JSON.stringify(record), "EX", this.opts.ttlSeconds) // expires unless renewed
    .sadd(this.opts.setKey, this.opts.nodeId)                               // "I exist" (stays)
    .exec();
}

/** Ids in `setKey` whose node key still exists, sorted. */
export async function liveNodeIds(redis, setKey, nodeKey) {
  const ids = await redis.smembers(setKey);          // everyone who ever registered
  if (ids.length === 0) return [];
  const records = await redis.mget(ids.map(nodeKey)); // one round trip for all
  return ids.filter((_, i) => records[i] !== null).sort(); // keep the ones still beating
}
```

**Why the TTL is 3× the beat interval.** One late beat (a GC pause, a slow Redis call) must not make a healthy server look dead. With a 1 s beat and a 3 s TTL, a server has to miss about three beats in a row to drop out.

**Timeline of a crash:**

```
gs-2:  beat ── beat ── beat ──X crash
key:   [====3s====]
            [====3s====]
                 [====3s====] ← last renewal
                              ...expires here (≤ 3 s after the crash)
ring (refresh every 1 s):                 sees gs-2 gone ≤ 1 s later
```

So a crashed game server leaves every ring within about 4 s. For gateways: 15 s + 5 s.

## 4. Walkthrough: gs-2 crashes during a busy minute

1. `gs-1`, `gs-2` and `gs-3` each beat every second. `gameserver:nodes = {gs-1, gs-2, gs-3}`, and all three node keys exist.
2. At t=0, `gs-2`'s machine loses power. No `stop()` runs, so the id stays in the set.
3. At t≈0–3 s, the gateways' and the matchmaker's `GameServerRing.refresh` still see `gameserver:node:gs-2`, so new duels can still be routed to `gs-2` (see Edge cases).
4. At t≤3 s the key expires. At the next refresh (≤1 s later), `liveNodeIds` returns `[gs-1, gs-3]`. Every ring is rebuilt the same way, because each builds it from the same sorted list (topic 13).
5. From now on the matchmaker sends new duels only to `gs-1` and `gs-3`. Game servers get an `onChange` callback and start taking over `gs-2`'s rooms (topic 18).
6. When `gs-2` restarts with the same id, its first beat re-adds it, and every ring includes it again within a second.

## 5. Edge cases and failure modes

- **The window before expiry.** For up to about 3 s after a crash, the dead server still looks alive. A `CREATE_ROOM` sent to it reaches nobody: `PUBLISH` returns 0 receivers, and the matchmaker puts both players back in the queue (topic 11).
- **A long pause or a blocked event loop over 3 s.** A healthy game server can be declared dead and its games moved. Crash takeover's leases (5 s, topic 18) and forwarding make this safe: a ring change alone doesn't take a room from a live owner.
- **Clean shutdown.** `Heartbeat.stop()` deletes the key and removes the id from the set in one `MULTI`, so others notice at their next refresh instead of after the TTL.
- **Redis down.** Beats fail (and are logged); after the TTL every node looks dead. Since everything depends on Redis anyway, this means the whole real-time system is down until Redis returns.
- **Clock differences between machines.** They don't matter: expiry is measured by Redis's own clock. `lastSeen` in the record is informational only.
- **Two processes started with the same id.** Both beat the same key, and the system thinks there is one node. Ids must be unique; this is enforced only by configuration (`NODE_ID`).

## 6. Trade-offs

- **TTL keys in Redis instead of a coordination service** (etcd, ZooKeeper, Consul). It reuses the Redis already running, with no new system to operate. You lose stronger guarantees such as watch notifications and consensus; here, readers poll every second.
- **Polling every second instead of keyspace notifications** (Redis can push "key expired" events). Polling is simpler and reliable, while expiry events can be delayed and are lost if the listener isn't connected. The cost is up to 1 s of extra detection time and one `SMEMBERS` + `MGET` per reader per second.
- **Different TTLs per role.** Game servers use 3 s, because a dead game server stalls live duels. Gateways use 15 s, because they're only needed for the online count, so false alarms cost more than slow detection.
- **A set that only grows on crashes.** It's simple, but see Known issues.

## 7. At 10x or 100x scale

- **Polling cost.** With 100 game servers and 200 gateways, every reader does an `MGET` of 100 keys per second. That's fine for Redis, but the set must be cleaned (see Known issues).
- **Faster detection.** You could shorten the TTL. But faster detection means more false positives, and the right fix is usually a dedicated coordinator (etcd leases with watch streams) or a service mesh's health checks.

## 8. Interview questions

1. **How do services find each other?** Each one writes a node key with a short expiry and adds its id to a set. Readers take the set and keep only ids whose key still exists.
2. **How is a crash detected?** A crashed process stops renewing its key, so Redis deletes it within one TTL (3 s for game servers). The next ring refresh sees it gone.
3. **Why is the TTL three times the beat interval?** So one or two late beats from GC or a slow network don't make a healthy server look dead. It trades a few seconds of detection time for fewer false alarms.
4. **Why not have servers remove themselves from the set?** They do on a clean shutdown, but a crashed process can't run any code. The expiring key is what handles crashes.
5. **What happens in the seconds before a dead server is noticed?** Messages to it reach nobody. The matchmaker checks the publish receiver count and re-queues the players, and live games recover through crash takeover.
6. **Why poll instead of subscribing to expiry events?** Expiry events can arrive late and are lost if the listener is disconnected. Polling once a second is simple and always converges.

## 9. Build it yourself

With ioredis, write `beat(id, ttlSec)` and `live()` (SMEMBERS + MGET filter). Start two "nodes" with `setInterval` beats, stop one *without* cleanup, and check that it drops out.

```ts
test("a node that stops beating drops out within the TTL", async () => {
  const a = startBeating("a", 1, 300), b = startBeating("b", 1, 300); // ttl 1 s, beat every 300 ms
  await sleep(400);
  expect(await live()).toEqual(["a", "b"]);
  clearInterval(b);                 // "crash": no cleanup
  await sleep(1500);
  expect(await live()).toEqual(["a"]);
  clearInterval(a);
});
```

## Known issues

- Ids of crashed nodes are never removed from `gameserver:nodes` or `gateway:nodes`. Only a clean `Heartbeat.stop()` runs `SREM`. Every reader `MGET`s all of them every second, and the list grows with every crash or redeploy that doesn't shut down cleanly.
- Node ids must be unique, and nothing checks that. Two processes started with the same `NODE_ID` would share one node key and look like a single server.
