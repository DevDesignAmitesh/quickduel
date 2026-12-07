# 02 — DB schema implementation

Implements `01-create-db-schema.md`.

## Stack

- Prisma **7.10.1** (latest stable 7.x) + `@prisma/adapter-pg`, Postgres 17 via Docker
- Package: `packages/db` (`@repo/db`), added to root workspaces
- Client generated to `packages/db/generated/prisma` (gitignored — run `db:generate` after install)
- `prisma.config.ts` loads the root `.env` (`DATABASE_URL`)

## Files

| File | Purpose |
| --- | --- |
| `docker-compose.yml` | Postgres only (`postgres:postgres@localhost:5432/games`) |
| `packages/db/prisma/schema.prisma` | Models + enums |
| `packages/db/prisma/migrations/*_init` | Initial migration |
| `packages/db/prisma/seed.ts` | Upserts the 3 game modes |
| `packages/db/index.ts` | Exports a singleton `prisma` + all generated types |

## Usage

```bash
bun run db:up        # start postgres (docker)
bun run db:migrate   # prisma migrate dev
bun run db:generate  # prisma generate
bun run db:seed      # seed game modes
bun run db:studio    # prisma studio
bun run db:down      # stop postgres
```

```ts
import { prisma, GameModeName } from "@repo/db";
```

## Decisions (beyond the 01 spec)

- IDs: UUID (`@db.Uuid`). Tables/columns snake_case via `@map`, fields camelCase in TS.
- Enums: `GameCategory`, `GameModeName`, `FollowStatus` (PENDING default), `GameStatus` (WAITING | IN_PROGRESS | FINISHED | ABANDONED, default WAITING), `GameOutcome` (WIN | LOSS | DRAW).
- Mode → category mapping lives in `seed.ts` (not enforceable in schema). `game_mode.name` is unique.
- `game.ended_at` nullable; `game.started_at` defaults to `now()`.
- `game_player.rating_after/outcome/ended_at` are required → insert the row **when the game ends**.
- Deletes: user delete cascades ratings/follows/game_players and sets `game.winner_id` null; a game mode with games can't be deleted.

## TODO

- Confirm `players` / `duration_s` for FASTEST_FINGERS_DUELS and MIND_SNAP_DUELS (seeded as 2 / 60).
