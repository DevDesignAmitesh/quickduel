# The Redis read cache

## 1. The problem

Every page of the site calls the API, and many calls read data that rarely changes:

- `whoami`, on every page load: "is this token's user real, and what's their name?"
- Riya's (1000) profile details: her username, join date, friend count, ratings.
- The list of game modes.
- Username search, as Meera (1480) types "ar" looking for Arjun (1500).

The production database is about 250 ms away from the API server (topic 24). A profile page with three queries takes most of a second, and every visitor repeats the same queries.

**Naive: cache everything for an hour.** Pages are fast, but Riya wins a game, her rating goes 1000 → 1017, and her profile still says 1000 for the next hour. She accepts Kabir's friend request and her friend count doesn't change.

**Naive 2: cache in each server's memory** (a `Map`). It's fast, but with two API servers each has its own copy, and invalidating ("this is out of date, delete it") on one doesn't touch the other.

**Naive 3: if the cache is down, return an error.** Redis restarts for 5 seconds, and every page fails even though Postgres is fine.

## 2. The solution in one paragraph

A small **read-through cache** in the shared Redis: `remember(key, ttl, load)` returns the cached JSON if present, otherwise runs the database query, stores the result with a **TTL** (time to live: how long before it expires), and returns it. Each kind of data gets a TTL matching how stale it may be: game modes 1 hour, profiles and `whoami` 5 minutes, search 1 minute. When something *known* changes it, the writer **deletes** the key (invalidation): accepting a friend request deletes both profiles, and saving a game deletes both players' profiles. The cache **fails open**: if Redis errors, it acts like a miss and goes to Postgres, so a cache outage only makes pages slower.

## 3. How it works here

**Files and functions**

- `packages/redis/src/cache.ts` → `CacheManager.get`, `set`, `del`, `remember` (all catch Redis errors)
- `packages/redis/src/keys.ts` → `cacheKeys`, `cacheTtl`
- Users of the cache:
  - `apps/http-backend/src/services/profile.service.ts` → `whoami` (`cache:user`), `getProfile` (`cache:profile`)
  - `apps/http-backend/src/services/friends.service.ts` → `search` (`cache:user-search`), `respondToRequest` (deletes profiles)
  - `apps/http-backend/src/services/meta.service.ts` → game modes (`cache:game-modes`)
  - `apps/worker/src/persist-game.ts` → `releasePlayers` (deletes `cache:profile` for both players)

**Keys and TTLs:**

| Key | What | TTL | Invalidated by |
|---|---|---|---|
| `cache:user:{uid}` | id, username, createdAt (`whoami`) | 300 s | expiry only |
| `cache:profile:{uid}` | username, joined, friend count, ratings | 300 s | friend accept, game saved |
| `cache:user-search:{query}` | up to 21 matching users | 60 s | expiry only |
| `cache:game-modes` | all modes | 3600 s | expiry only |

Not cached on purpose: game history and win/loss stats (`loadGames`: "changes after every game").

**Key code** (`cache.ts`):

```ts
async get<T>(key: string): Promise<T | null> {
  try {
    const raw = await this.redis.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch { return null; }                       // Redis down: treat as a miss (fail open)
}

async remember<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
  const hit = await this.get<T>(key);
  if (hit !== null) return hit;                  // fast path: ~1 ms
  const value = await load();                    // slow path: Postgres, ~250 ms+
  if (value !== null && value !== undefined)     // don't cache "not found"
    await this.set(key, value, ttlSeconds);      // set() also swallows errors
  return value;
}
```

**The flow:**

```
GET /profile/riya ─► remember(cache:profile:riya, 300, loadDetails)
                       ├─ hit  ──────────────────────────────► respond (~1 ms)
                       └─ miss ─► Postgres (3 queries) ─► SET EX 300 ─► respond
worker saves g7 ─────► DEL cache:profile:riya cache:profile:kabir   (next read reloads 1017)
```

## 4. Walkthrough: Riya wins and checks her profile

1. 10:00:00: Kabir views Riya's profile. Miss → Postgres → cached: rating 1000, friends 3. TTL 300 s.
2. 10:01:00: Riya beats Kabir. The worker saves g7 (rating 1000 → 1017), then `releasePlayers` deletes `cache:profile:riya` and `cache:profile:kabir`.
3. 10:01:02: Riya opens her profile. Miss → Postgres → 1017, cached again. The stale 1000 was never served after the save.
4. 10:02:00: Riya accepts Meera's friend request. `respondToRequest` deletes both profiles, and the next view shows 4 friends.
5. Her game list and win count on the same page are never cached, so they always come from Postgres.
6. Meanwhile, Meera searches "riy". `cache:user-search:riy` holds the result for 60 s, shared by everyone who types the same thing.

## 5. Edge cases and failure modes

- **Redis down.** Every `get` returns null and every `set` and `del` does nothing. Pages are slower but work. But invalidations that fail are *lost*: if `del` fails, the stale value stays until its TTL (at most 5 minutes).
- **A user that doesn't exist.** `load` returns `null`, which isn't cached (the `value !== null` check), so a newly registered username works immediately for profiles.
- **Dates.** JSON turns `Date` into a string, so cached values are built with ISO strings to begin with (`profile.service.ts`: "dates are kept as ISO strings"). The cached and uncached shapes are identical.
- **Many requests for the same missing key at once** (a **cache stampede**). Each one misses and runs the query. There's no lock or request coalescing (see Known issues).
- **Search keys are lowercased** (`cacheKeys.userSearch`), so "Riya" and "riya" share an entry. The caller is filtered out *after* the cache, so the shared entry works for every user.

## 6. Trade-offs

- **TTL plus targeted deletes**, not one or the other. Deletes handle known changes immediately, and the TTL bounds staleness for everything else (a username search missing a user who registered 30 s ago).
- **Shared Redis, not in-process memory.** One copy for all API servers, and invalidation works everywhere. The cost is a network round trip, but it's on the same machine (about 1 ms).
- **Cache *after* authorization.** `whoami` caches the user, but the JWT is still verified on every request. A deleted user can keep passing `whoami` for up to 5 minutes, since `cache:user` isn't deleted on account deletion (there is no account deletion yet).
- **What's not cached:** anything that changes every game (history, stats) and anything per-viewer (friendship status between two users). Caching those would need many more invalidations.

## 7. At 10x or 100x scale

- **Stampedes on hot keys.** A popular streamer's profile expires, and hundreds of requests hit Postgres at once. You'd add request coalescing (one loader per key, others wait) or refresh the value slightly *before* it expires.
- **Memory.** Search keys grow with the number of distinct queries; Redis needs a `maxmemory` with an eviction policy (`allkeys-lru`), which isn't configured in this compose file.
- **Sharing Redis.** The same Redis holds live game state. At scale you'd split cache traffic onto its own Redis so a cache spike can't slow down live duels.

## 8. Interview questions

1. **What is a read-through cache?** The code asks the cache first. On a miss it loads from the database, stores the result with a TTL and returns it, so the next reader gets the fast path.
2. **How do you keep cached profiles from showing old ratings?** The worker deletes both players' profile keys right after saving a game, and accepting a friend request deletes both profiles. The 5-minute TTL covers anything missed.
3. **What does "fail open" mean here?** If Redis errors, the cache acts like a miss and the request goes to Postgres. A cache outage makes pages slower, not broken.
4. **Why not cache the game history?** It changes after every game, so it would need invalidation on every save for little gain. It's served by an index (topic 22) instead.
5. **Why don't you cache `null`?** A "not found" would stick for 5 minutes, so a user who registers right after someone looked them up would appear missing. Skipping nulls avoids that.
6. **What's a cache stampede and is it handled?** Many requests miss the same key at once and all hit the database. It isn't handled here; you'd fix it with a per-key lock or by refreshing hot keys early.

## 9. Build it yourself

Write `remember(key, ttl, load)` over ioredis with fail-open behaviour. Count calls to `load`.

```ts
test("remember caches, invalidates, and fails open", async () => {
  let loads = 0; const load = async () => ({ rating: 1000 + loads++ });
  expect(await remember("p:riya", 60, load)).toEqual({ rating: 1000 });
  expect(await remember("p:riya", 60, load)).toEqual({ rating: 1000 });  // hit
  expect(loads).toBe(1);
  await del("p:riya");                                                    // game saved
  expect(await remember("p:riya", 60, load)).toEqual({ rating: 1001 });
  const broken = new Redis({ port: 1, maxRetriesPerRequest: 0, lazyConnect: true });
  expect(await rememberWith(broken, "p:x", 60, load)).toEqual({ rating: 1002 }); // no throw
});
```

## Known issues

- No stampede protection: concurrent misses on one key all run the database query (`cache.ts` → `remember`).
- A failed `del` (Redis briefly down) is swallowed, so the stale value stays until its TTL with no retry.
- `cache:user:{uid}` (`whoami`) is never invalidated. If a user's row changed or was deleted, `whoami` keeps answering from the cache for up to 5 minutes.
- Cache and live game state share one Redis with no `maxmemory` or eviction policy in `deploy/docker-compose.yml`.
