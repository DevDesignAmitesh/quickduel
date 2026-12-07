# 08 — tests implementation

Implements `07-tests-for-all-till-now.md` as `packages/tests` (`@repo/tests`).

## Run

```bash
bun run db:up     # postgres + redis must be running
bun run test      # from root: all 98 tests, ~7s
cd packages/tests && bun test game-core validators   # unit only, no services needed
```

## Layout

```
packages/tests
  bunfig.toml          preload helpers/setup.ts (loads the root .env)
  helpers/server.ts    boots the real express app on a random port + fetch client
  helpers/fixtures.ts  createUser (register+login via API), createFinishedGame, cleanupTestData
  game-core/  validators/  redis/  db/  http-backend/{app,auth,friends,profile,lib}
```

| Area | Tests | Covers |
| --- | --- | --- |
| game-core | 13 | determinism, rooms, scoring, too-fast, standings |
| http-backend routes | 56 | every endpoint: success + errors, response shape, caching, 1v1 profile |
| http-backend app/lib | 10 | health, 404, bad JSON, CORS, jwt, bcrypt cost |
| validators | 8 | singleton, messages, field limits |
| redis | 11 | singletons, pub/sub, cache TTL/null/JSON |
| db | 5 | seed, unique constraints, defaults, cascades |

## Conventions

- Backend tests hit the real app + real Postgres/Redis (no mocks).
- Each run's users use a unique email domain; `afterAll` deletes them, their games and `test:*` Redis keys.
- `http-backend` exports `./app` and `./lib/*` for tests.

## Learnings

- **zod 4: `z.email().trim()` validates before trimming** → `" a@b.com "` was rejected. Fixed: `z.string().trim().toLowerCase().pipe(z.email())`.
- **Prisma: `orderBy` on an enum sorts by declaration order,** not alphabetically.
- **`expect(prismaQuery).rejects` hangs/fails in bun** (PrismaPromise is lazy). Use try/catch and assert the error code (`P2002`).
- **`bun test` doesn't load the root `.env`** → preload via `bunfig.toml`.
- **Global type augmentations (`express.d.ts`) aren't seen by other packages** → `/// <reference>` in `middlewares/auth.ts`.

## Open

- `whoami` caches for 300s, so a deleted user's token passes until expiry. Clear `cacheKeys.user(id)` when account deletion is added.
