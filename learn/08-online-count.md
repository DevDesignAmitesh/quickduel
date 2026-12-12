# The online-users count without N² messages or drift

## 1. The problem

The home page shows "1,284 online" and a strip of usernames (Riya, Arjun, Kabir, Meera…). It sounds trivial.

**Naive approach 1: tell everyone about every change.** When someone connects or disconnects, send every connected user the new count.
- 1,000 users online, and in a busy minute 300 of them connect or disconnect. That's 300 events × 1,000 recipients = 300,000 messages a minute, just for a counter.
- Doubling the users roughly quadruples the messages, because both the number of events and the number of recipients double. That's **N²** (the cost grows with the square of the number of users).

**Naive approach 2: a shared counter in Redis.** `INCR stats:online` on connect, `DECR` on disconnect, and read it when needed. That's cheap, but it **drifts** (slowly becomes wrong and never recovers).
- Gateway `gw-2` holds 400 sockets and crashes. None of its 400 `DECR`s ever run.
- The counter now says 400 more people are online than really are, forever, until someone resets it by hand.
- After a few crashes the home page claims 3,000 online users when there are 900.

This project actually had the INCR/DECR counter first, and replaced it (spec 15).

## 2. The solution in one paragraph

Each gateway already writes a heartbeat record to Redis every 5 seconds (topic 7). It now puts its **live connection count** and a **sample of up to 30 usernames** in that record. Every 5 seconds, each gateway reads the *other* gateways' records, adds up their counts, adds its *own* live count, and sends one `ONLINE` frame to each of its users. A crashed gateway's record simply expires (15 s), so its users drop out of the total by themselves. The count is always rebuilt from current facts, never accumulated, so it can't drift. The cost is one small frame per user every 5 seconds, which grows with N, not N².

## 3. How it works here

**Files and functions**

- `apps/gateway-server/src/registry.ts` → `NodeRegistry` (the heartbeat record: `{port, connections: users.size, users: users.usernames(30)}`)
- `apps/gateway-server/src/server.ts` → `broadcastOnline` (every `onlineIntervalMs`, 5,000 ms by default), `onlineFrame`, `onOpen` (sends `onlineFrame()` right away)
- `packages/redis/src/registry.ts` → `nodeRecords` (parses the live records, skipping `exclude`)
- `packages/validators/src/realtime.ts` → `ONLINE_SAMPLE = 30`, the `ONLINE` frame type
- `apps/client/src/lib/realtime/client.ts` → `case "ONLINE"`

**Redis keys:** `gateway:node:{id}`, a JSON record with a 15 s TTL, rewritten every 5 s; `gateway:nodes` (a SET).

**Key code** (`gateway-server/src/server.ts`):

```ts
async function broadcastOnline() {
  // Everyone else's last heartbeat; skip our own (we use our live numbers instead).
  const records = await nodeRecords(redis, gatewayKeys.nodes(), gatewayKeys.node, [nodeId]);
  let count = 0; const names: string[] = [];
  for (const r of records) {
    const n = Number(r.connections);
    if (Number.isFinite(n)) count += n;                       // ignore malformed records
    if (Array.isArray(r.users)) for (const u of r.users) if (typeof u === "string") names.push(u);
  }
  otherNodesOnline = count;   // cached for sockets that connect before the next tick
  otherNodesUsers = names;
  const data = onlineFrame();                                 // built once...
  for (const user of users.all()) send(user.ws, data);        // ...sent to each local socket
}

function onlineFrame(): string {
  const names = new Set(users.usernames(ONLINE_SAMPLE));     // local users first, live
  for (const name of otherNodesUsers) { if (names.size >= ONLINE_SAMPLE) break; names.add(name); }
  return frame("ONLINE", { count: otherNodesOnline + users.size, users: [...names] });
}
```

**How it fits together:**

```
gw-1 (600 sockets) ── every 5 s: gateway:node:gw-1 = {connections: 600, users:[30 names]} (TTL 15 s)
gw-2 (400 sockets) ── every 5 s: gateway:node:gw-2 = {connections: 400, users:[...]}
gw-3 (284 sockets) ── every 5 s: ...

gw-1 every 5 s: read gw-2 + gw-3 records → 684, plus its own live 600 = 1,284
                → one ONLINE frame to each of its 600 sockets
```

Messages per 5 s: one frame per user (1,284), plus one `SMEMBERS` + `MGET` per gateway. It grows linearly.

## 4. Walkthrough: gw-2 crashes with 400 users on it

1. Before: gw-1 has 600, gw-2 has 400, gw-3 has 284. Every user sees 1,284.
2. At t=0, gw-2's process is killed. Its 400 sockets drop. No cleanup code runs.
3. At t≈1–5 s, gw-1's next `broadcastOnline` still reads gw-2's record (`connections: 400`), so it still shows 1,284. The last record is up to 15 s old.
4. Meanwhile, the 400 dropped clients reconnect with backoff (500 ms, 1 s, 2 s…). Most land on gw-1 and gw-3. gw-1's *live* `users.size` goes up at once, so for a few seconds those users are counted twice (once live on their new gateway, once in gw-2's stale record).
5. At t≤15 s, `gateway:node:gw-2` expires. The next tick on every gateway leaves it out.
6. After that, the count is exactly the sum of live sockets again, about 1,284 if everyone reconnected. **No drift:** nothing was "decremented"; the number is recomputed from what exists.

With the old INCR/DECR counter, step 6 would show 1,684 forever.

## 5. Edge cases and failure modes

- **A new socket between ticks.** `onOpen` sends `onlineFrame()` immediately, using the last cached sum of other gateways plus the live local count. The new user is counted on their first frame (`gateway-server/src/server.ts` → `onOpen`).
- **A malformed record.** `Number.isFinite` and `Array.isArray` guards skip it, and `nodeRecords` skips records that don't parse as JSON.
- **The same username on two gateways during a KICK.** The `Set` in `onlineFrame` removes duplicate names, but the *count* may include them for one tick.
- **Redis down.** `broadcastOnline` throws, the error is logged by its interval's `.catch`, and users keep the last value they received.
- **Clean shutdown.** `NodeRegistry.deregister` → `Heartbeat.stop` deletes the record at once, so there's no 15 s lag.

## 6. Trade-offs

- **Eventually correct, not exact.** The count can be up to about 5 s stale, and up to 15 s wrong after a crash. For a "who's online" badge that's fine; for billing it wouldn't be.
- **Piggybacking on heartbeats.** There's no new key, writer or timer to maintain. The record grows by up to 30 usernames per gateway.
- **Each gateway computes the total itself** instead of one process computing it and broadcasting. There's no single point of failure, and the cost is one cheap Redis read per gateway per tick.
- **A sample of names, not the full list.** It's bounded at 30, so the frame stays small at any scale. The strip shows *some* online users, not a searchable list.

## 7. At 10x or 100x scale

- At 1M users across 200 gateways, each tick sends 1M small frames every 5 s (200k/s). That's real bandwidth for a badge. You'd send `ONLINE` only to users on pages that show it, only when the number changes noticeably, or less often (every 30 s).
- Reading 200 gateway records per gateway per tick is 40,000 key reads every 5 s, which is fine. You could also have one aggregator write `stats:online` (a value recomputed each time, so it still can't drift) for gateways to read.

## 8. Interview questions

1. **Why not broadcast a message on every connect and disconnect?** Each event goes to every user, so the cost grows with the square of the number of users. Periodic snapshots cost one frame per user per interval.
2. **What's wrong with an INCR/DECR counter in Redis?** If a gateway crashes, its decrements never happen and the counter is permanently too high. It drifts and never corrects itself.
3. **How does your count avoid drift?** It's recomputed every 5 s from each gateway's latest heartbeat, which expires if the gateway dies. Nothing accumulates, so errors disappear on their own.
4. **How stale can the number be?** Up to the 5 s tick normally, and up to the 15 s heartbeat TTL after a gateway crash. Users who reconnect elsewhere may be counted twice for that window.
5. **Why does each gateway add its own live count instead of reading its own record?** Its own record can be up to 5 s old, while its live socket count is exact and free. That makes local joins show up immediately.
6. **How do you keep the username list from growing?** Each gateway publishes at most 30 names, and the frame is capped at 30 after removing duplicates, local users first.

## 9. Build it yourself

Simulate gateways as objects with a `sockets` count and a heartbeat record in a `Map` with expiry times (no Redis needed). Write `total(self, now)` = live count + the sum of others' unexpired records.

```ts
test("a crashed gateway drops out; no drift", () => {
  const reg = new Registry();                          // records with expiresAt
  reg.beat("gw-1", 600, 0, 15_000); reg.beat("gw-2", 400, 0, 15_000);
  expect(reg.total("gw-1", 600, 1_000)).toBe(1000);    // own live + others
  // gw-2 crashes at t=1s (stops beating); gw-1 keeps beating
  reg.beat("gw-1", 600, 10_000, 15_000);
  expect(reg.total("gw-1", 600, 14_000)).toBe(1000);   // stale record still counted
  expect(reg.total("gw-1", 600, 16_000)).toBe(600);    // expired: correct again
});
```

## Known issues

- After a gateway crash, users who reconnect elsewhere are counted twice until the dead gateway's record expires (up to 15 s).
- Every connected user gets an `ONLINE` frame every 5 s, even on pages that don't show the count (for example, mid-duel).
