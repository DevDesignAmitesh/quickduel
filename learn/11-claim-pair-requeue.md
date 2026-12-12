# Claiming a pair atomically, and re-queueing when CREATE_ROOM reaches no one

## 1. The problem

The matchmaker's tick (topic 9) read the queue, ran `findPairs` in memory, and decided: **Arjun (1500) vs Meera (1480)**. That decision was made on a *snapshot*. Between reading the queue and acting on it, the real world moved:

- Meera tapped "Cancel" 5 ms ago.
- Arjun's tab already got matched by another matchmaker pass (say a second matchmaker briefly believed it was the leader).

**Naive approach:** for the chosen pair, `SET user:arjun:state playing:g7`, then `SET user:meera:state playing:g7`, then `ZREM` both from the queue.
- If Meera cancelled, she's now "in a game" she walked away from. Arjun waits on a `MATCH_FOUND` against someone who's gone.
- If Arjun was taken by another pass, he's now in two games, and the second `SET` overwrote the first game's state.

Then the second half: the matchmaker sends `CREATE_ROOM` to the game server that the hash ring names (topic 13). But that server crashed 1 second ago; its heartbeat hasn't expired yet, so the ring still names it.
- The message goes to a channel nobody listens on.
- Arjun and Meera are marked `playing:g7`, but g7 doesn't exist anywhere.
- They're out of the queue, their screens say "searching", and any new "Play" answers `ALREADY_IN_GAME`. They're stuck until the state's TTL runs out.

## 2. The solution in one paragraph

**Claiming** both players is one Lua script: it checks that *both* are still `searching`, and only then removes both from the queue and sets both to `playing:{gid}`. If either check fails, nothing changes and the pair is skipped; the other player stays queued for the next tick. **Creating** the room is a Redis `PUBLISH`, which returns how many subscribers received the message. If that's 0, no game server got `CREATE_ROOM`, so a second Lua script **releases** the pair: it puts both back in the queue with their *original* join times (so they keep their place), but only if they are still in that exact game.

## 3. How it works here

**Files and functions**

- `packages/redis/src/scripts.ts` → `CLAIM_PAIR` / `rtScripts.claimPair`, `RELEASE_PAIR` / `rtScripts.releasePair`
- `apps/matchmaker/src/matchmaker.ts` → `tick` (the claim loop), `createRoom` (publish, then release if nobody received it)
- `apps/game-server/src/game-server.ts` → `createRoom` (the receiver)

**Redis keys:** `user:{uid}:state` (`searching` → `playing:{gid}`, TTL 120 s), `users:pool`, `users:joined`, channel `gs:{nodeId}`.

**Key code: the claim** (`scripts.ts`):

```lua
-- CLAIM_PAIR  KEYS: stateA, stateB, pool, joined   ARGV: a, b, playingValue, playingTtl
if ARGV[1] == ARGV[2] then return 0 end                         -- never pair someone with themselves
if redis.call('GET', KEYS[1]) ~= 'searching'
   or redis.call('GET', KEYS[2]) ~= 'searching' then return 0 end -- either one cancelled or was taken
redis.call('ZREM', KEYS[3], ARGV[1], ARGV[2])                   -- out of the rating queue
redis.call('ZREM', KEYS[4], ARGV[1], ARGV[2])                   -- out of the join-time queue
redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[4])              -- both: playing:{gid}, 120 s
redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[4])
return 1
```

**Key code: create, or undo** (`matchmaker.ts` → `createRoom`):

```ts
const receivers = owner
  ? await this.redis.publish(rtChannels.gameServer(owner),
      message<GameServerMessage>("CREATE_ROOM", { gid, seed: randomInt(1, MAX_SEED),
                                                   durationMs: this.durationMs, players }))
  : 0;
if (owner && receivers > 0) return owner;          // a game server got it
console.warn(`[matchmaker] game server ${owner} did not receive ${gid}; re-queueing both players`);
await rtScripts.releasePair(this.redis, gid, a, b); // undo the claim
return null;
```

```lua
-- RELEASE_PAIR  KEYS: stateA, stateB, pool, joined
--               ARGV: a, b, playingValue, searchingTtl, ratingA, ratingB, joinedA, joinedB
for i = 1, 2 do
  if redis.call('GET', KEYS[i]) == ARGV[3] then        -- still in *this* game? (not a newer one)
    redis.call('SET', KEYS[i], 'searching', 'EX', ARGV[4])
    redis.call('ZADD', KEYS[3], ARGV[4 + i], ARGV[i])  -- back in the pool with the same rating
    redis.call('ZADD', KEYS[4], ARGV[6 + i], ARGV[i])  -- original joinedAt: keeps their place
  end
end
```

**Timeline:**

```
matchmaker                         Redis                              game server
findPairs → (arjun, meera)
claimPair ───────────────────────► both 'searching'? → ZREM, SET playing:g7 ✓
PUBLISH gs:gs-2 CREATE_ROOM ──────► receivers = 0  (gs-2 just died)
releasePair ─────────────────────► still playing:g7? → searching + ZADD (old joinedAt)
next tick (250 ms): ring may still name gs-2 → same again …
… ≤ ~4 s later gs-2 leaves the ring → CREATE_ROOM to gs-1 ──────────► receivers = 1 → room
```

## 4. Walkthrough: Meera cancels at the exact moment she's matched

1. Tick at t: the snapshot has Arjun and Meera, both `searching`, and `findPairs` pairs them.
2. Meera's gateway runs `SEARCH_CANCEL` (topic 10) at the same moment. Redis runs the two scripts one after the other, never interleaved.
3. **Case A: cancel runs first.** Meera's state is deleted and she's removed from both sets. Then `CLAIM_PAIR` sees Meera isn't `searching` and returns 0. The matchmaker `continue`s. Arjun was never touched: he's still `searching` and still in both sets, keeping his original join time, and is paired at the next tick.
4. **Case B: the claim runs first.** Both are set to `playing:g7`. Then `SEARCH_CANCEL` sees `playing:g7`, not `searching`, and returns 0, so no `MM_CANCELLED` is sent. `MATCH_FOUND` arrives a moment later and Meera plays. Her cancel simply lost the race, cleanly.

In both cases the system ends in a consistent state. There's never a half-claimed pair.

**And the dead-server case:** Arjun and Meera are claimed for g7, `PUBLISH` returns 0, and `releasePair` restores both with their original join times. They're back at the front of the queue, so they're paired first on the next tick, quite possibly with each other again, once the ring routes to a live server.

## 5. Edge cases and failure modes

- **A player is both left and right of a pair in one tick.** `findPairs` marks players as `taken`, so a player appears in at most one pair per tick. Across matchmakers, `CLAIM_PAIR`'s `searching` check is the guarantee.
- **The same user paired with themselves.** This could only happen with corrupted queue data. The script returns 0 when `a == b`.
- **Release after the player moved on.** `RELEASE_PAIR` only restores a player whose state is still exactly `playing:{this gid}`. If they somehow joined a newer game, it leaves them alone.
- **The matchmaker crashes between claim and publish.** Both players are `playing:{gid}` with no room anywhere. Nothing releases them. They're stuck until the 120 s TTL expires (see Known issues).
- **The game server receives it but fails to create the room.** For example, it crashes right after receiving it, or the crash-takeover lease (topic 18) refuses a duplicate. `receivers` was 1, so no release happens. Same 120 s wait (see Known issues).
- **No live game servers at all.** The tick doesn't even claim (`router.size === 0`), so players stay queued.

## 6. Trade-offs

- **Lua claim instead of a distributed lock** around the whole tick. The claim is tiny, has no lock to time out, and is correct even if two matchmakers run at once. The leader lock (topic 12) only avoids wasted work.
- **The `PUBLISH` receiver count as an acknowledgement.** It's free and immediate, and it covers the most common failure (a server that died but is still on the ring). It's not a real acknowledgement: "received" doesn't mean "room created". A real ack (the game server confirming, or a timeout that releases) would be stronger but adds a round trip and more state.
- **Keeping the original `joinedAt` on release.** It's fair, because players who were unlucky go first next time. Their wait stats (`WaitStats`) then include the failed attempt, which is honest.
- **A 120 s `playing` TTL as the last resort** frees stuck players eventually. Too short would free players mid-game, which is why the game server refreshes it (topic 16).

## 7. At 10x or 100x scale

- **Claims are cheap,** one short script per pair. 1,000 pairs a second is fine.
- **Missing acknowledgements** become a real problem at scale: with many servers and frequent deploys, "received but not created" happens more often, and each case strands two players for 2 minutes. You'd add a `ROOM_CREATED` reply (or a check that `room:{gid}` exists after a deadline) and release the pair when it doesn't arrive.

## 8. Interview questions

1. **Why claim both players in one script?** The pair was chosen from a snapshot, and either player may have cancelled or been taken since. The script checks both and claims both in one atomic step, so you never get half a pair.
2. **What happens if one of them cancelled?** The claim returns 0 and changes nothing. The other player keeps their place in the queue and is paired next tick.
3. **How do you know the game server got `CREATE_ROOM`?** Redis `PUBLISH` returns the number of subscribers that received the message. Zero means the owning server is gone, so the pair is released back into the queue.
4. **Why restore the original join time?** So players who lost their match through no fault of their own keep their place at the front. It keeps oldest-first fairness intact.
5. **Why does release check `playing:{gid}`?** So an old release can't overwrite a newer state. It only undoes this exact claim.
6. **What failure is still not handled?** A matchmaker crash between claim and publish, or a server that receives `CREATE_ROOM` and then fails. Players stay marked as playing for up to the 120 s TTL. A real acknowledgement with a timeout would fix it.

## 9. Build it yourself

Implement `claim(a, b, gid)` and `release(a, b, gid, ratings, joinedAts)` as Lua scripts with ioredis. Then test the races:

```ts
test("claim is all-or-nothing; release restores place only for the same game", async () => {
  await queue("arjun", 1500, 1000); await queue("meera", 1480, 2000);
  await cancel("meera");
  expect(await claim("arjun", "meera", "g7")).toBe(0);
  expect(await redis.get("state:arjun")).toBe("searching");     // untouched
  await queue("meera", 1480, 3000);
  expect(await claim("arjun", "meera", "g7")).toBe(1);
  await release("arjun", "meera", "g7", [1500, 1480], [1000, 3000]);
  expect(await redis.zscore("joined", "arjun")).toBe("1000");    // original place
  await redis.set("state:meera", "playing:g8");
  expect(await release("arjun", "meera", "g7", [1500, 1480], [1000, 3000])).toBe(0); // g8 left alone
});
```

## Known issues

- A `PUBLISH` receiver count over 0 is treated as "room created". If the game server crashes right after receiving `CREATE_ROOM`, or refuses it, both players stay `playing:{gid}` with no room. They're out of the queue, get no `MATCH_FOUND`, and any new "Play" returns `ALREADY_IN_GAME` until the 120 s TTL expires.
- A matchmaker crash between `claimPair` and the `PUBLISH` strands the pair the same way.
