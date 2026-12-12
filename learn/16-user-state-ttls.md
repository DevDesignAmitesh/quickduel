# TTLs on user state, and why "playing" keeps being refreshed

## 1. The problem

Every player has one Redis key that says what they're doing: `user:{uid}:state`. It's missing (idle), `searching`, or `playing:{gid}`. The gateway uses it to refuse a second search and to resume a game, and the matchmaker uses it to skip players who aren't really searching.

**Naive 1: no expiry.** States are set and deleted by code.
- Riya (1000) is matched with Kabir (1030), and the matchmaker sets both to `playing:g7`. The game server for g7 crashes before creating the room, and nothing ever deletes the state.
- From now on, every time Riya taps "Play" she gets `ALREADY_IN_GAME`. Forever. Only a manual `DEL` in Redis fixes her account.

**Naive 2: a short fixed expiry.** Set `playing:g7` with a 2-minute TTL and let it expire.
- That works for a 60 s duel when everything is fast. Now the worker is backed up and takes 3 minutes to save games, or a future mode lasts 3 minutes. At minute 2 the state expires *while Arjun is still in the game*.
- Arjun's second tab (or a stale click) sends "Play": the search lock sees no state and queues him (topic 10). He's matched into a second game while the first is still running.

You need states that **can't get stuck forever** and **can't expire while still true**.

## 2. The solution in one paragraph

Every state key has a **TTL** as a safety net: `searching` for 90 s, `playing:{gid}` for 120 s, so a crash anywhere eventually frees the player. While a game is actually running, its game server **refreshes** `playing:{gid}` every 30 seconds, so the key can't expire mid-game no matter how long the game lasts. Every refresh and every delete is **conditional**: it only touches the key if it still holds the *expected* value (`playing:g7`). That way a late refresh or a late cleanup can never extend or delete a newer state.

## 3. How it works here

**Files and functions**

- `packages/redis/src/keys.ts` → `rtKeys.userState`, `rtTtl.searching = 90`, `rtTtl.playing = 120`, `rtTtl.playingRefreshMs = 30_000`, `rtTtl.presence = 30`, `rtTtl.userName = 3600`
- `packages/redis/src/scripts.ts`:
  - `SEARCH_JOIN` (sets `searching`)
  - `CLAIM_PAIR` (sets `playing:{gid}`)
  - `RELEASE_PAIR` (back to `searching`, only if it still holds `playing:{gid}`)
  - `EXPIRE_IF_EQUALS` / `rtScripts.expireIfEquals`
  - `DEL_IF_EQUALS` / `rtScripts.delIfEquals`
- `apps/game-server/src/game-server.ts` → `tick` (the 30 s refresh check), `refreshPlaying`
- `apps/worker/src/persist-game.ts` → `releasePlayers` (deletes `playing:{gid}` after saving)
- `apps/worker/src/worker.ts` → the `failed` handler (releases players even if saving failed for good)

**All per-user keys:**

| Key | Values | TTL | Set by | Cleared by |
|---|---|---|---|---|
| `user:{uid}:state` | `searching` | 90 s | search join | cancel, claim, or expiry |
| `user:{uid}:state` | `playing:{gid}` | 120 s, refreshed every 30 s | claim | worker after the save (if equal), or expiry |
| `presence:{uid}` | gateway id | 30 s, refreshed on ping | gateway connect | gateway close (if equal), or expiry |
| `user:{uid}:name` | username | 1 h | search join | expiry |

**Key code: the refresh** (`game-server.ts`):

```ts
// in tick(), for each LIVE room this server owns:
if (now - meta.refreshedAt >= rtTtl.playingRefreshMs) {   // every 30 s
  meta.refreshedAt = now;
  work.push(this.refreshPlaying(room));
}

private async refreshPlaying(room: Room): Promise<void> {
  await Promise.all(Object.keys(room.players).map((uid) =>
    // only if the key still says playing:{this game}: never revive or extend another state
    rtScripts.expireIfEquals(this.redis, rtKeys.userState(uid), `playing:${room.id}`, rtTtl.playing)));
}
```

```lua
-- EXPIRE_IF_EQUALS  KEYS: key   ARGV: expected, ttlSeconds
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('EXPIRE', KEYS[1], ARGV[2])
return 1
```

**Key code: the release** (`worker/src/persist-game.ts` → `releasePlayers`):

```ts
await Promise.all(job.players.map((p) =>
  rtScripts.delIfEquals(redis, rtKeys.userState(p.uid), `playing:${job.gid}`))); // only this game's state
```

**The life of one state:**

```
t=0     claimPair         playing:g7  EX 120   → expires at 120 if nothing else happens
t=30    game-server tick  EXPIRE 120 (if equal) → expires at 150
t=60    game ends; last refresh ran at 60       → expires at 180 at the latest
t=60.3  worker saves g7   DEL (if equal)        → idle; Riya can search again
```

## 4. Walkthrough: the worker is down when Riya and Kabir's game ends

1. t=0: claimed, both `playing:g7` (120 s).
2. t=30 and t=60: the game server refreshes both (`expireIfEquals`), and they now expire at t=180.
3. t=60.2: the game ends, and the save job is queued. The worker is down, so the job waits in BullMQ.
4. The room is finished, so `tick` skips it (the `finished` branch `continue`s) and refreshes stop.
5. t=180: both state keys expire. Riya and Kabir are idle and can search again, even though the game isn't saved yet. Their ratings haven't changed.
6. t=400: the worker comes back and saves g7 with ratings computed from Postgres at that moment (topic 19). `releasePlayers` runs `delIfEquals(state, "playing:g7")`. By now Riya is `playing:g9` (she started a new game), so the delete does nothing. **Her new game isn't broken.** That's exactly why the delete is conditional.

## 5. Edge cases and failure modes

- **The matchmaker crashes after claiming, or the game server never creates the room.** No refresh ever happens, so the state expires 120 s after the claim and the player is free (topic 11).
- **The game server crashes mid-game.** Refreshes stop until a survivor takes the room over and resets `meta.refreshedAt` (topic 18). The 120 s TTL comfortably covers the ~5 s takeover.
- **A save fails for good** (a deleted user, or 5 failed attempts). The worker's `failed` handler still calls `releasePlayers`, so nobody stays locked in a game that will never be saved (`worker.ts`).
- **A late refresh after the worker already released the player** and they started searching. `expireIfEquals` sees `searching`, not `playing:g7`, and does nothing.
- **Duration versus TTL.** The refresh interval (30 s) is a quarter of the TTL (120 s), so the game server can miss three refreshes in a row before a running game's state could expire.

## 6. Trade-offs

- **A TTL as a safety net plus explicit cleanup**, instead of only one of them. Cleanup makes the normal path fast (free to search ~300 ms after the game). The TTL makes every failure path end eventually.
- **The refresh lives in the game server**, the process that knows the game is still running. It costs about 2 Redis calls per room every 30 s, which is negligible.
- **Compare-and-act everywhere** (`expireIfEquals`, `delIfEquals`, `RELEASE_PAIR`'s check). Each is a tiny Lua script and a little more code, but it removes a whole class of "late message clobbers new state" bugs.
- **Choosing the TTL lengths.** 120 s keeps the worst case after a crash short, and 90 s for searching keeps the queue clean. The search state not being refreshed is a gap (see Known issues).

## 7. At 10x or 100x scale

- **Refresh load.** At 100k concurrent duels, refreshes are about 200k calls every 30 s (~7k/s). Fine, but you could batch them in one pipeline per tick.
- **Expiry storms.** Many keys with the same TTL expire in bursts. Redis handles that, but adding a little jitter to TTLs smooths it.

## 8. Interview questions

1. **Why put a TTL on the user state at all?** Any process can crash between setting and clearing it. The TTL guarantees a player can't be stuck "in a game" forever.
2. **Then why refresh it?** A fixed TTL could run out while the game is still going (a long mode, a slow worker), letting the player start a second game. The game server re-arms it every 30 s while the room is live.
3. **Why are refreshes and deletes conditional?** A slow refresh or a late cleanup could hit a newer state, like a new search or a new game. Checking the value first makes them affect only the state they were meant for.
4. **What happens if the worker is down when a game ends?** Refreshes stop when the game ends, so the players are freed within 2 minutes even though the save is pending. When the worker returns, its conditional delete leaves their new state alone.
5. **How did you choose 30 s and 120 s?** The refresh happens four times per TTL, so three missed refreshes are tolerated, and 2 minutes is a tolerable worst-case lockout after a crash.
6. **What's the general pattern here?** A lease with an owner value: a key with an expiry, renewed by whoever is responsible, and changed only by someone who proves it holds the expected value.

## 9. Build it yourself

With ioredis, implement `expireIfEquals` and `delIfEquals` as Lua scripts, and a fake game server that refreshes every 300 ms with a TTL of 1 s.

```ts
test("refreshed state survives; stale cleanup can't delete a new state", async () => {
  await redis.set("state:riya", "playing:g7", "EX", 1);
  const t = setInterval(() => expireIfEquals("state:riya", "playing:g7", 1), 300);
  await sleep(2500);
  expect(await redis.get("state:riya")).toBe("playing:g7");   // outlived its TTL
  clearInterval(t);
  await redis.set("state:riya", "playing:g9");                 // she moved on
  expect(await delIfEquals("state:riya", "playing:g7")).toBe(-1);
  expect(await redis.get("state:riya")).toBe("playing:g9");
});
```

## Known issues

- `searching` (90 s) is never refreshed while a player waits. After 90 s alone in the queue they're dropped as a ghost while their client still shows "searching" (also in topics 9 and 10).
- Once a game ends, the players are freed by the TTL within about 2 minutes even if the worker is down. They can play new games before their previous result and rating change are saved. Ratings are then computed in the order the worker processes the jobs.
