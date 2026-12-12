# Stateless gateways: presence, per-node channels, forwarding

## 1. The problem

Players connect over WebSockets: long-lived connections that stay open so the server can push messages at any time. One server can hold maybe tens of thousands of them, so you run several **gateways** (servers whose only job is to hold player sockets). Riya (1000) connects to gateway `gw-1`; Kabir (1030) lands on `gw-2` because the load balancer picked it.

They're matched, and the game server (which runs the duel) wants to send each of them a question. Problems with the naive designs:

- **Game logic inside the gateway.** If the duel runs on `gw-1`, how does it reach Kabir's socket on `gw-2`? And if `gw-1` restarts, the game is gone along with the sockets.
- **Broadcast every frame to every gateway.** Each gateway checks "is this user mine?". With 10 gateways, every frame is sent 10 times and dropped 9 times. At 10,000 duels with 2 frames per answer, that's a lot of wasted traffic.
- **Riya opens a second tab, which lands on `gw-2`.** Now she has two sockets on two machines. Which one gets her questions? Both? Neither, because each gateway thinks the other one has her?

## 2. The solution in one paragraph

Gateways are **stateless** for game purposes: they hold sockets and nothing else that matters. When a user connects, the gateway writes a **presence key** in Redis, `presence:{uid} = gw-1`, meaning "this user's socket is on gw-1". Every process has its **own pub/sub channel**: gateways listen on `gw:{nodeId}`, game servers on `gs:{nodeId}`. To reach Kabir, the game server reads `presence:kabir` (→ `gw-2`) and publishes a `DELIVER {to: [kabir], frame}` message on `gw:gw-2` only. The gateway forwards the frame as is, without reading it. If the same user connects somewhere else, the newest connection wins: the old gateway gets a `KICK` and closes the old socket.

## 3. How it works here

**Files and functions**

- `apps/gateway-server/src/server.ts`:
  - `onOpen` (writes presence, kicks the old gateway, resumes a game or search)
  - `onMessage` (search, cancel, answer, ping)
  - `publishToGame` (routes by the ring, topic 13)
  - `onBusMessage` (DELIVER / KICK)
  - `onClose`
- `apps/gateway-server/src/users.ts` → `UserManager` (the sockets on this node; a newer socket replaces an older one)
- `apps/game-server/src/sender.ts` → `flush`, `toPublishes` (presence lookup + one DELIVER per gateway)
- `packages/redis/src/keys.ts` → `rtKeys.presence`, `rtChannels.gateway`, `rtChannels.gameServer`, `rtTtl.presence = 30`
- `packages/redis/src/scripts.ts` → `setIfFreeOrEquals`, `delIfEquals`

**Redis keys:** `presence:{uid}` → gateway id, TTL 30 s. Channels: `gw:{id}` and `gs:{id}`.

**Key code: game server to player** (`game-server/src/sender.ts` → `toPublishes`):

```ts
const uids = [...new Set(out.flatMap((o) => o.to))];
const gateways = uids.length ? await redis.mget(uids.map(rtKeys.presence)) : []; // one round trip
const gatewayOf = new Map(uids.map((uid, i) => [uid, gateways[i] ?? null]));
for (const { to, frame } of out) {
  const byGateway = new Map<string, string[]>();          // group recipients by gateway
  for (const uid of to) {
    const gw = gatewayOf.get(uid);
    if (!gw) continue;                                     // offline: skip; they resume later
    byGateway.set(gw, [...(byGateway.get(gw) ?? []), uid]);
  }
  for (const [gw, recipients] of byGateway)               // one PUBLISH per gateway
    publishes.push([rtChannels.gateway(gw), message("DELIVER", { to: recipients, frame })]);
}
```

**Key code: newest connection wins** (`gateway-server/src/server.ts` → `onOpen`):

```ts
const res = await redis.multi()
  .set(rtKeys.presence(userId), nodeId, "EX", rtTtl.presence, "GET") // set mine, return the old value
  .get(rtKeys.userState(userId))                                     // searching / playing:{gid}?
  .exec();
const prevNode = res?.[0]?.[1] as string | null;
if (prevNode && prevNode !== nodeId)                                 // was on another gateway:
  await redis.publish(rtChannels.gateway(prevNode), message("KICK", { uid: userId }));
```

**The picture:**

```
          ┌──────── Redis ────────────────────────────────┐
          │ presence:riya = gw-1    presence:kabir = gw-2  │
          │ channels: gw:gw-1  gw:gw-2  gs:gs-1            │
          └───────────────────────────────────────────────┘
 Riya ═ws═ gw-1 ──PUBLISH gs:gs-1 (ANSWER)──► game server gs-1
                                                │ MGET presence:riya, presence:kabir
 Kabir ═ws═ gw-2 ◄──PUBLISH gw:gw-2 (DELIVER)───┤
 Riya  ═ws═ gw-1 ◄──PUBLISH gw:gw-1 (DELIVER)───┘
```

**Keeping presence alive.** Presence expires after 30 s. The gateway pings every socket every 10 s, and each pong (plus each client `PING`) refreshes it with `setIfFreeOrEquals`. That only sets the key if it's missing or already ours, so a stale socket can't steal presence back from a newer one.

**Remembering the game.** The gateway peeks at frames it forwards. A `MATCH_FOUND` sets `user.gid`; a `GAME_END` clears it (`onBusMessage`). That lets the gateway check "is this your game?" on `ANSWER` without asking anyone.

## 4. Walkthrough: Riya opens a second tab on another gateway

1. Tab 1 is connected to `gw-1`: `presence:riya = gw-1`, and she is `playing:{gid}`.
2. Tab 2 connects through the load balancer to `gw-2`. `onOpen` on `gw-2` runs `SET presence:riya gw-2 EX 30 GET` and gets back `gw-1`.
3. `gw-2` publishes `KICK {uid: riya}` on `gw:gw-1`. `gw-1`'s `onBusMessage` closes tab 1's socket with code `4000` ("connected from another session"). The client sees code 4000 and shows "replaced" instead of reconnecting (`client.ts` → `onclose`).
4. `gw-2` read `user:riya:state = playing:{gid}`, so it sends `RESUME` to the game server. The game server replies with `MATCH_FOUND` + her current `QUESTION` + `STATE`, and these now go to `gw-2` because presence says so.
5. Tab 1's socket closes on `gw-1`, and `onClose` runs `delIfEquals(presence:riya, "gw-1")`. The key holds `gw-2`, so it returns `-1` ("someone else owns it") and `gw-1` does nothing more: no `LEAVE` is sent and the game isn't touched.
6. If she opened both tabs on the *same* gateway, `UserManager.add` closes the older socket directly, with no Redis involved.

## 5. Edge cases and failure modes

- **A gateway crashes.** Its sockets die with it. Presence keys expire within 30 s, and frames for those users are skipped meanwhile (`if (!gw) continue`, or published to a dead channel with nobody listening). When players reconnect to another gateway, `onOpen` overwrites presence and resumes their game. The node key expires in 15 s, so the online count drops them (topic 8).
- **The user disconnects mid-game.** `onClose` sends `LEAVE` to the game server, which marks them `connected: false` and tells the opponent via `STATE`. The game keeps running on its timer.
- **Disconnect and reconnect race.** The close and the new connect for one user run in order on that gateway's per-user chain (topic 6), so a `LEAVE` can't arrive after the `RESUME`.
- **A frame for a user who just left.** The gateway's `onBusMessage` finds no user in `UserManager` and skips them.
- **No game server alive.** `publishToGame` returns `false` when the ring is empty, and the client gets `ERROR NO_GAME_SERVER`.
- **Redis pub/sub is fire-and-forget.** If a gateway is briefly disconnected from Redis, frames published meanwhile are lost. The client recovers on reconnect, when `RESUME` sends the full state again.

## 6. Trade-offs

- **Per-node channels plus a presence lookup.** Each frame goes only to the right gateway, for the cost of one `MGET` per flush. Broadcasting to all gateways would skip the lookup but multiply the traffic by the number of gateways.
- **Redis pub/sub instead of Kafka or NATS.** It's already there, fast, and simple. It has no delivery guarantee and no replay. That's acceptable because every important state can be re-sent from the game server on `RESUME`.
- **Newest socket wins.** This is simple and matches what users expect ("I switched to my phone"). The downside: two tabs fight if both keep reconnecting. The client stops on code 4000 to prevent that loop.
- **A 30 s presence TTL with 10 s pings.** Three missed pings are tolerated. A crashed gateway's users look "present" for up to 30 s, and their frames are lost until they reconnect.

## 7. At 10x or 100x scale

- **Redis pub/sub throughput** is the first limit: every frame passes through one Redis. Fixes: sharded pub/sub (Redis 7 `SPUBLISH`) or a message bus such as NATS.
- **Many small publishes.** At 100x you'd batch more frames per publish.
- **Presence key count.** A million presence keys is fine for Redis memory. The ping refresh rate (one write per user per 10 s, about 100k writes/s at 1M users) is the cost to watch; you could refresh less often with a longer TTL.

## 8. Interview questions

1. **What makes your gateways stateless?** They hold sockets but no game state. Who is where lives in Redis presence keys and the game lives on the game server, so any gateway can serve any user and a gateway crash only drops connections.
2. **How does a game server reach a player on another machine?** It reads `presence:{uid}` to find the gateway and publishes a `DELIVER` on that gateway's own channel. The gateway writes the frame to the socket unchanged.
3. **Why not broadcast every frame to all gateways?** Each frame would be sent N times and dropped N−1 times. Per-node channels plus a lookup send it once.
4. **What happens when the same user connects twice?** The new gateway's `SET … GET` returns the old gateway, which receives a `KICK` and closes the old socket. The old gateway's cleanup sees presence is no longer its own and leaves the game alone.
5. **Why is presence refreshed with a conditional set?** A slow, stale socket could otherwise overwrite presence and steal frames back from the user's new connection. `setIfFreeOrEquals` only refreshes a key that's missing or already ours.
6. **What do you lose with Redis pub/sub?** Messages published while a subscriber is disconnected are gone, with no retry or replay. The design tolerates this because reconnect triggers a full state resend.

## 9. Build it yourself

Use two ioredis connections and simulate two "gateways" as objects that each subscribe to `gw:{id}` and keep a `Map<uid, string[]>` of received frames. Write `connect(gw, uid)` (sets presence with `GET`, and KICKs the old gateway) and `send(uid, frame)` (looks up presence and publishes to that gateway only).

```ts
test("frames go to the right gateway; newest connection wins", async () => {
  const g1 = await gateway("gw-1"), g2 = await gateway("gw-2");
  await connect(g1, "riya");
  await send("riya", "Q1"); await tick();
  expect(g1.frames("riya")).toEqual(["Q1"]); expect(g2.frames("riya")).toEqual([]);
  await connect(g2, "riya"); await tick();
  expect(g1.kicked).toContain("riya");
  await send("riya", "Q2"); await tick();
  expect(g2.frames("riya")).toEqual(["Q2"]);
});
```

## Known issues

- `publishToGame` ignores the number of receivers that `PUBLISH` returns. If the owning game server just died, answers go to a channel nobody listens on and are silently lost until the ring updates (also noted in topic 18).
- Crashed gateways' ids stay in the `gateway:nodes` set forever. `Heartbeat.stop` only removes them on a clean shutdown, so the set grows with every crash and is read on every online tick.
