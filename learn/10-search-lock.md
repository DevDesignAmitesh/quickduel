# One search per account, and why it's done in Lua

## 1. The problem

Riya (1000) has the game open in two tabs and taps "Play" in both at the same moment. Or she's already in a duel and a stale tab sends "Play" again.

A search touches four Redis keys: her state, her rating in `users:pool`, her join time in `users:joined`, and her username. The naive code in the gateway:

```ts
const state = await redis.get(`user:riya:state`);        // 1. check
if (state) return "ALREADY_IN_GAME_OR_SEARCHING";
await redis.set(`user:riya:state`, "searching", "EX", 90); // 2. act
await redis.zadd("users:pool", 1000, "riya");
await redis.zadd("users:joined", Date.now(), "riya");
```

Every `await` is a gap where another process can run. This is a **check-then-act race**: the check and the action aren't one step.

**Race 1: already in a game.**
```
gateway (Riya's stale tab)          matchmaker
GET user:riya:state → "searching"?  (no: nil, she's between games)
                                    claimPair(riya, kabir): state = playing:g1
SET user:riya:state searching       ← overwrites playing:g1 !
ZADD users:pool riya
```
Riya is now in game g1 and also back in the queue. The next tick can match her into a *second* game while the first is running, and her state no longer says `playing:g1`. When she reconnects, nothing resumes g1.

**Race 2: a crash halfway through.** The gateway sets `searching`, then dies before the `ZADD`s. Riya isn't in the queue, but her state says `searching`, so every new "Play" answers `ALREADY_SEARCHING` for the next 90 seconds.

## 2. The solution in one paragraph

The check and all four writes run inside one **Lua script** on Redis. Redis runs a script to the end before running any other command, so nothing can happen between "is she free?" and "add her to the queue". Either she's free and all four keys are written, or she isn't and nothing changes, and the script returns her current state so the gateway can answer `ALREADY_SEARCHING` or `ALREADY_IN_GAME`. Cancelling works the same way: one script that removes her only if she's still `searching`.

## 3. How it works here

**Files and functions**

- `packages/redis/src/scripts.ts`:
  - `SEARCH_JOIN` (Lua) and `rtScripts.searchJoin`
  - `SEARCH_CANCEL` (Lua) and `rtScripts.searchCancel`
  - `LuaScript.run` (EVALSHA, falling back to EVAL)
- `apps/gateway-server/src/server.ts`:
  - `onMessage` cases `"MM_SEARCH"` and `"MM_CANCEL"`
  - `onClose` (a disconnect cancels the search, but only if presence was still ours)
- `apps/matchmaker/src/matchmaker.ts` → ghost cleanup (removes queue entries whose state is gone)

**Redis keys:** `user:{uid}:state` (`searching`, TTL 90 s), `users:pool`, `users:joined`, `user:{uid}:name` (TTL 1 h).

**Key code** (`scripts.ts`):

```lua
-- SEARCH_JOIN   KEYS: state, pool, joined, name
--               ARGV: uid, rating, searchingTtl, now, username, nameTtl
local state = redis.call('GET', KEYS[1])
if state then return state end                       -- busy: return 'searching' or 'playing:{gid}'
redis.call('SET',  KEYS[1], 'searching', 'EX', ARGV[3]) -- claim the account
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[1])           -- pool: uid -> rating
redis.call('ZADD', KEYS[3], ARGV[4], ARGV[1])           -- joined: uid -> now
redis.call('SET',  KEYS[4], ARGV[5], 'EX', ARGV[6])     -- username for MATCH_FOUND
return false                                            -- (nil in TS) = joined
```

```lua
-- SEARCH_CANCEL  KEYS: state, pool, joined   ARGV: uid
if redis.call('GET', KEYS[1]) ~= 'searching' then return 0 end -- already matched? don't touch
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
redis.call('ZREM', KEYS[3], ARGV[1])
return 1
```

**How scripts are sent.** `LuaScript` stores the SHA-1 of the source and calls `EVALSHA` (run a cached script by its hash), so the script body isn't sent on every call. On a `NOSCRIPT` error (Redis restarted or the cache was flushed), it falls back to `EVAL` once with the full source.

```ts
async run(redis, keys, args) {
  try { return await redis.evalsha(this.sha, keys.length, ...keys, ...args); }
  catch (err) {
    if (!(err instanceof Error) || !err.message.includes("NOSCRIPT")) throw err;
    return redis.eval(this.source, keys.length, ...keys, ...args);
  }
}
```

## 4. Walkthrough: Riya taps Play in two tabs at the same moment

Tab A is on `gw-1`. Tab B opened later, so it took over her presence (topic 5), but say both send `MM_SEARCH` within a millisecond, while tab A's socket hasn't closed yet.

1. Both gateways call `getSprintRating(riya)` and get 1000.
2. Both send `EVALSHA SEARCH_JOIN` to Redis. Redis runs them **one after the other**, never interleaved.
3. The first script: `GET user:riya:state` is nil, so it sets `searching` (90 s) and adds her to `users:pool` (1000) and `users:joined` (now). It returns nil → `"JOINED"` → that tab gets `MM_SEARCHING`.
4. The second script: `GET` returns `"searching"`, so it returns that string and writes nothing. → `"ALREADY_SEARCHING"` → that tab gets `ERROR ALREADY_SEARCHING`.
5. Exactly one queue entry exists. When tab A closes, `onClose` on `gw-1` runs `delIfEquals(presence:riya, "gw-1")`, which returns `-1` because tab B's gateway owns presence now. So `gw-1` does **not** cancel the search. The search survives the old tab closing (tested in `packages/tests/realtime/flow.test.ts`: "two tabs on one account…").

**If she's already in a duel:** the script returns `"playing:g1"` → `ERROR ALREADY_IN_GAME`, and the queue isn't touched.

## 5. Edge cases and failure modes

- **Cancel after being matched.** The matchmaker's `claimPair` already set `playing:{gid}`, so `SEARCH_CANCEL` sees it isn't `searching` and returns 0. The gateway sends no `MM_CANCELLED`, and `MATCH_FOUND` arrives instead. The cancel can't break a match already made.
- **The gateway dies mid-search.** Nothing is half-written, because the script wrote everything at once. Her `searching` state expires after 90 s, and the matchmaker's ghost cleanup removes queue entries whose state has gone.
- **The user disconnects while searching.** `onClose` → `searchCancel`, but only if this gateway still owned presence (`delIfEquals` returned 1 or 0, not −1).
- **Redis restarts.** The script cache is empty, so `EVALSHA` returns `NOSCRIPT`, and `LuaScript.run` falls back to `EVAL`. Callers never notice.
- **A long-running script.** These scripts do 1–5 commands on known keys, which takes microseconds. Redis blocks everything else while a script runs, so scripts must stay this small.

## 6. Trade-offs

- **Lua instead of `MULTI/EXEC`.** A transaction (`MULTI`) queues commands and runs them together, but it can't *decide* based on a value it read inside the transaction. `WATCH` + `MULTI` (optimistic locking: abort if a watched key changed) can, but it needs retry loops, and under contention retries pile up. Lua is one round trip with no retries.
- **Lua instead of `SET NX`.** `SET user:riya:state searching NX` atomically claims the state, but the two `ZADD`s are still separate commands. A crash in between leaves the half-written state from Race 2.
- **The state key as the lock.** One key, `user:{uid}:state`, means "what is this user doing". It's both the lock and the data, so there's no separate lock to forget to release. Its TTL is the safety net if everything else fails.
- **The cost of Lua.** Scripts are harder to read and test than TypeScript, and a slow script blocks Redis. Here they're short and covered by integration tests.

## 7. At 10x or 100x scale

- **Script speed.** Scripts are O(log N) per `ZADD`, so they stay fast.
- **Redis Cluster.** The real issue is sharding: in a cluster, all keys used by one script must be in the same **hash slot** (the shard a key lives on). `user:riya:state` and the global `users:pool` would usually be on different shards, so this script wouldn't run as is. You'd shard the queue (for example, by region) and use **hash tags**, `{eu}:users:pool` and `{eu}:user:riya:state`, so that everything a script touches lands in the same slot.

## 8. Interview questions

1. **What's a check-then-act race?** You read a value, decide, then write, and another process changes the value between your read and your write. Here a matchmaker could put a player in a game between the gateway's "is she free?" and "queue her".
2. **Why is a Lua script atomic in Redis?** Redis runs one command at a time, and a script counts as one command: it runs to the end before anything else. No other client can see or change the keys halfway through.
3. **Why not `MULTI/EXEC`?** A transaction can't branch on a value read inside it. `WATCH` adds optimistic retries, which is more code and more round trips under contention. Lua does the read, the decision and the writes in one step.
4. **Why not just `SET NX` for the state?** It locks the state, but the queue writes are separate commands, so a crash between them leaves a user marked searching who isn't in the queue.
5. **How does cancel avoid undoing a match?** The cancel script only deletes if the state is still `searching`. If the matchmaker already set `playing:{gid}`, cancel does nothing.
6. **What does EVALSHA buy you?** It sends a 40-character hash instead of the whole script on every call. If Redis has forgotten the script, it replies `NOSCRIPT` and the client re-sends the source once.
7. **What breaks in Redis Cluster?** All keys in one script must share a hash slot, and a per-user key plus a global queue usually don't. You'd shard the queue and put matching hash tags on the keys.

## 9. Build it yourself

With ioredis, implement `join(uid, rating)` twice: once naive (GET, then SET + ZADD with an `await sleep(5)` between them), once as a Lua script. Fire 50 concurrent joins for the same user, plus one "matchmaker" that sets `playing:g1` in the middle.

```ts
test("Lua join never overwrites playing and never double-queues", async () => {
  await redis.del("state:riya", "pool");
  const joins = Array.from({ length: 50 }, () => luaJoin("riya", 1000));
  const claim = (async () => { await sleep(1); await redis.set("state:riya", "playing:g1"); })();
  await Promise.all([...joins, claim]);
  const state = await redis.get("state:riya");
  expect(["searching", "playing:g1"]).toContain(state);
  expect(await redis.zcard("pool")).toBeLessThanOrEqual(1);
  // and with the naive version, run it a few times: you'll see state "searching" after the claim
});
```

## Known issues

- The 90 s `searching` TTL is never refreshed while the player waits (see topic 9). After 90 s alone in the queue, the player's state expires and they're silently removed, while their client still shows "searching".
