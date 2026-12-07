# 04 — HTTP APIs implementation + learnings

Implements `03-inital-http-apis.md`.

## Layout

```
apps/http-backend/src
  handlers/     routes only (path -> controller, auth middleware)
  controllers/  parse input (Validator) + send response (sendSuccess/sendError)
  services/     business logic, caching, throws HttpError
  repos/        prisma queries only
  lib/          env, jwt, password, response, validate, http-error
packages/redis       RedisManager + CacheManager singletons (ioredis), cacheKeys/cacheTtl
packages/validators  zod schemas behind Validator singleton (shared with client)
```

Run: `bun run db:up` (postgres + redis) → `bun run http:dev` → `localhost:4000/api/v1`.

## Routes

| Route | Cache |
| --- | --- |
| `POST /auth/register`, `POST /auth/login` | — |
| `POST /friends/requests {sendTo}` | — |
| `PATCH /friends/requests {sentBy, status}` | clears both profiles on accept |
| `GET /friends/search?q=` | 60s, per query |
| `GET /profile/whoami` | 300s |
| `GET /profile/:username` | details 300s; games never |

Response shape: `{ success: true, message, data }` / `{ success: false, message }`.

Profile (one route; viewer comes from the token → `isMe`, `friendship`):
`{ id, username, joinedAt, friendsCount, ratings[], isMe, friendship, stats, recentGames[{ me, opponent }], headToHead[] }`
Games are 1v1, so each recent game has a single `opponent` (not an array).

## Learnings

- **Use ioredis, not node-redis.** BullMQ only supports ioredis; mixing both means two clients and two sets of connections. Subscribers and BullMQ need their own connection → `RedisManager.createConnection()` (BullMQ: `maxRetriesPerRequest: null`).
- **Don't set `enableOfflineQueue: false`.** Commands sent before the connection is ready are dropped, so each worker's first requests never cache. Keep the queue; use `commandTimeout: 500` so the cache still fails open when Redis is down.
- **Cache must fail open.** Every cache read/write is try/catch → falls back to DB. Verified with Redis stopped (200s, ~15ms).
- **Cached values go through JSON.** Return ISO date strings from services, not `Date`, or cached vs fresh responses differ.
- **Keep all cache keys in `cacheKeys`** so writers and invalidators can't drift; invalidate on writes that change cached data (e.g. friend accept → friend count).
- **Express 5 `req.query` is read-only.** Validate in controllers (`parse(schema, req.query)`), not by reassigning in middleware.
- **`findUnique` can't take `OR`.** Use `findFirst` for "request in either direction".
- **Bun + `node:cluster` works only on Linux** (SO_REUSEPORT). Cluster runs only when `NODE_ENV=production`; dev is single process.
- **Windows: stale Bun servers can share port 4000** without an error. If responses look old, check `netstat -ano | grep :4000`.
- **`availableParallelism()` over `os.cpus().length`:** same count, but `cpus()` can return `[]` in some containers (0 workers). Loop `i < n`, not `i <= n`.
- **Usernames:** email local part; if taken, add one random suffix (`jane_k3f9q2`), no check-and-retry loop. The unique constraint catches the rare clash (409, "try again").
- **Search filters self in code, not SQL,** so one cache entry per query is shared by all users. Excluding self in SQL would need a per-user cache key.
- **Spec fixes:** bcrypt rounds 10 (not 4); login checks the compare result (401); no requests to self or non-existent users.

## Open

- A rejected request blocks any new request between the two users forever. Decide if re-sending should be allowed.
