# Matchmaking: sorted sets, a widening rating window, oldest first

## 1. The problem

Four players tap "Play" within a few seconds of each other:

| Player | Rating | Tapped Play at |
|---|---|---|
| Riya | 1000 | t = 0 s |
| Arjun | 1500 | t = 1 s |
| Kabir | 1030 | t = 2 s |
| Meera | 1480 | t = 3 s |

**Naive 1: first come, first served.** Pair whoever is waiting longest with the next person: Riya with Arjun. That's a 1000 vs 1500 duel. Elo expects Arjun to win about 95% of the time (topic 20), so Riya gets crushed and Arjun gains almost nothing. Then Kabir plays Meera, another 450-point mismatch.

**Naive 2: only exact-ish matches.** Pair players only within ±50 rating. Riya and Kabir (30 apart) match, and so do Arjun and Meera (20 apart). But at 3 a.m., when only Riya (1000) and Arjun (1500) are online, they wait forever.

**Naive 3: a database query per user per tick**, like `SELECT * FROM queue WHERE rating BETWEEN x AND y ORDER BY joined LIMIT 1`. With 2,000 people searching and 4 ticks a second, that's 8,000 queries a second, and two matchmaker passes can grab the same opponent.

You want close matches when possible, a guaranteed match eventually, fairness (whoever waited longest gets served first), and all of it cheap.

## 2. The solution in one paragraph

Waiting players live in two Redis **sorted sets** (a ZSET is a set where each member has a numeric score, kept ordered by score): `users:pool` scores each user by rating, and `users:joined` by the time they started searching. Four times a second, one matchmaker reads the whole queue in a few calls and pairs players in memory. Each player has a **rating window**, how far from their own rating they'll accept an opponent. It starts at ±50 and grows by 25 per second waited, up to ±400. After 20 seconds, anyone is acceptable. Players are served **oldest first**, and each takes the closest-rated free player inside their window.

## 3. How it works here

**Files and functions**

- `apps/matchmaker/src/matcher.ts` → `WINDOW`, `ratingWindow(waitedMs)`, `findPairs(entries, now)`: pure functions with no Redis, easy to test
- `apps/matchmaker/src/matchmaker.ts` → `Matchmaker.tick` (reads the queue, removes ghosts, pairs, claims, `createRoom`)
- `apps/matchmaker/src/main.ts` → `loop("tick", 250ms)`, run only while `lock.isLeader` (topic 12)
- `apps/matchmaker/src/metrics.ts` → `WaitStats` (p50/p95 wait time, logged every 60 s)
- `apps/gateway-server/src/server.ts` → `onMessage` case `"MM_SEARCH"`: gets the rating, then `rtScripts.searchJoin` (topic 10)
- `apps/gateway-server/src/ratings.ts` → `getSprintRating` (from Postgres; 1000 for a new player)

**Redis keys**

| Key | Type | Content |
|---|---|---|
| `users:pool` | ZSET | uid → rating |
| `users:joined` | ZSET | uid → joinedAt (ms) |
| `user:{uid}:state` | string | `searching` (90 s TTL) / `playing:{gid}` |
| `user:{uid}:name` | string | username, for `MATCH_FOUND` |

**The window:**

```ts
export const WINDOW = { base: 50, perSecond: 25, max: 400, anyoneAfterMs: 20_000 };

export function ratingWindow(waitedMs: number): number {
  if (waitedMs >= WINDOW.anyoneAfterMs) return Infinity;     // 20 s: anyone will do
  return Math.min(WINDOW.max, WINDOW.base + WINDOW.perSecond * (Math.max(0, waitedMs) / 1000));
}
// 0 s → 50, 2 s → 100, 6 s → 200, 14 s → 400 (cap), 20 s → Infinity
```

**The pairing loop** (`findPairs`, shortened):

```ts
const byRating = [...entries].sort((a, b) => a.rating - b.rating || a.joinedAt - b.joinedAt);
for (const u of entries) {                       // entries are oldest first: fairness
  if (taken.has(u.userId)) continue;
  const window = ratingWindow(now - u.joinedAt);
  // walk left and right in rating order to the nearest *untaken* neighbour,
  // stopping as soon as the gap reaches the window (strictly inside counts)
  const match = better(u, left, right);          // closer rating wins; a tie goes to the older one
  if (!match) continue;
  taken.add(u.userId); taken.add(match.userId);
  pairs.push([u, match]);
}
```

**One tick** (`matchmaker.ts` → `tick`):

```
ZRANGE users:joined 0 -1 WITHSCORES     → everyone, oldest first
ZMSCORE users:pool uid1 uid2 ...         → their ratings          } 3 calls for the
MGET user:uid1:state ...                 → still "searching"?     } whole queue
  ghosts (no state or no rating) → ZREM from both sets
findPairs(live, now)                     → pairs in memory
for each pair: claimPair (Lua, topic 11) → CREATE_ROOM to the ring owner (topic 13)
```

## 4. Walkthrough: the four players above

The ticks run every 250 ms. Look at the tick at t = 3.0 s, right after Meera joins:

1. `ZRANGE users:joined` gives the oldest-first list: Riya (0 s), Arjun (1 s), Kabir (2 s), Meera (3 s). In rating order: Riya 1000, Kabir 1030, Meera 1480, Arjun 1500.
2. **Riya** has waited 3 s, so her window is 50 + 75 = **125**. Her neighbour on the right is Kabir at 30 points away (30 < 125). There's no one on her left. She is matched with Kabir.

   Kabir was in fact matchable earlier: at t = 2.0 s, Riya's window was 100, and Kabir had just joined. So the real match happened at the t = 2.0 s or 2.25 s tick, as soon as Kabir appeared.
3. **Arjun** has waited 2 s, so his window is **100**. On his left, Meera is 20 points away (20 < 100). He is matched with Meera as soon as she joins.
4. Each pair goes through `claimPair` and `CREATE_ROOM`. `WaitStats` records each player's wait: Riya about 2 s, Kabir about 0 s, Arjun about 2 s, Meera about 0 s.

**Now 3 a.m., only Riya (1000) and Arjun (1500):**

| Waited | Riya's window | Gap 500 inside? |
|---|---|---|
| 0 s | 50 | no |
| 6 s | 200 | no |
| 14 s | 400 (cap) | no |
| 20 s | Infinity | **yes**: matched |

So both are guaranteed a game within about 20 s, at the cost of a mismatch. Elo makes it fair in the end: if Riya wins, she gains 30 points; if she loses, she loses only 2.

## 5. Edge cases and failure modes

- **Ghosts.** The gateway crashed, or a player's `searching` key expired, but they're still in the sorted sets. The tick sees `state !== "searching"` or no rating, and removes them with `ZREM` (`tick`, the ghost cleanup block).
- **A cancel during a tick.** The pair is chosen from a snapshot, but `claimPair` re-checks both are still `searching` inside Lua. If not, the pair is skipped and the other player stays queued for the next tick (topic 11).
- **The window is asymmetric.** Only the *older* player's window is checked. A player who has waited 15 s (window 400) can match a newcomer 350 away, even though the newcomer's own window is only 50. This is deliberate: the long waiter is served.
- **An odd number of players.** The last one simply waits for the next tick.
- **No game server alive.** Pairs are found but not claimed (`router.size === 0` → warn and return), so players stay queued instead of being stuck in a game nowhere.
- **Two matchmakers ticking at once.** Normally impossible because of the leader lock. Even if it happens, `claimPair` is atomic, so nobody is matched twice (tested in `packages/tests/realtime/flow.test.ts`, "two matchmakers ticking at once never double-match anyone").

## 6. Trade-offs

- **Read the whole queue every tick and pair in memory**, instead of a range query per user. It's 3 Redis calls per tick whatever the queue size, and simple, testable logic. The cost: the work and the data transferred grow with the queue, 4 times a second.
- **One global pass, oldest first**, instead of globally optimal pairing (minimising the total rating gap is an assignment problem). This is greedy: fast and fair to long waiters, but not optimal.
- **The window numbers (50, +25/s, 400, 20 s)** are tuning choices. They favour quick games over perfect matches, which suits 60-second duels.
- **Ratings from Postgres at search time.** One query per search. The rating can't change while searching, because ratings only change when a game is saved, and you can't be in a game while searching.

## 7. At 10x or 100x scale

- **Reading everyone 4 times a second.** At 100k players searching, that's megabytes per tick. Fix: shard the queue by rating bucket or by region, and run one matchmaker per shard.
- **`findPairs` cost.** It sorts (N log N), then scans neighbours, which can approach N² when many neighbours are already taken. You'd use a structure that skips taken players (a balanced tree or linked list in rating order).
- **One leader is a throughput ceiling.** Sharding gives each shard its own leader.
- **Better quality.** Add latency or region to the match score, and use a rating-uncertainty measure (Glicko, a rating system that also tracks how sure it is of each rating) to widen windows for new players.

## 8. Interview questions

1. **Why two sorted sets?** One orders players by rating, for finding neighbours. The other orders them by join time, for oldest-first fairness and for computing how long each has waited. Both are read in a few calls per tick.
2. **How does the rating window work?** It starts at ±50, grows by 25 per second waited, caps at ±400, and after 20 seconds anyone matches. Close matches when possible, a guaranteed game within about 20 s.
3. **How do you make matching fair?** Players are processed in join order, so whoever waited longest picks first, and their wider window decides. Ties in rating distance go to whoever waited longer.
4. **What are ghosts, and how are they handled?** Queue entries whose user is no longer searching, for example after a gateway crash or an expired state. Each tick checks their state key and removes them from both sets.
5. **Why pair in memory instead of querying per user?** Three round trips per tick replace thousands of queries, and the pairing logic is a pure function I can unit test with fake clocks.
6. **What stops two matchmakers from matching the same player twice?** Only the leader ticks, and each pair is claimed by an atomic Lua script that checks both players are still searching. The claim is the real guarantee.
7. **What would you change for 100k concurrent searchers?** Shard the queue by rating range or region, give each shard its own matchmaker, and use a data structure that skips already-matched players instead of rescanning.

## 9. Build it yourself

Write `window(waitedMs)` and `pairs(queue, now)` as pure functions. Test with this cast:

```ts
import { expect, test } from "bun:test";
import { pairs } from "./mm";
const q = (id: string, rating: number, joinedAt: number) => ({ id, rating, joinedAt });
test("close pairs first; far pair only after 20 s", () => {
  const four = [q("riya", 1000, 0), q("arjun", 1500, 1000), q("kabir", 1030, 2000), q("meera", 1480, 3000)];
  expect(pairs(four, 3000).map((p) => p.map((x) => x.id).sort())).toEqual([["kabir", "riya"], ["arjun", "meera"]]);
  const two = [q("riya", 1000, 0), q("arjun", 1500, 0)];
  expect(pairs(two, 19_999)).toEqual([]);
  expect(pairs(two, 20_000)).toHaveLength(1);
});
```

## Known issues

- `user:{uid}:state = searching` has a 90 s TTL (`rtTtl.searching`) and nothing refreshes it. A player alone in the queue for more than 90 s becomes a ghost: the next tick silently removes them, while their screen still says "searching". The gateway only refreshes `presence`, not the search state.
- Every tick reads the entire queue (`ZRANGE … 0 -1`) four times a second. That's fine at today's scale, but it's the first thing to break as the queue grows (see section 7).
