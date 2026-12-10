# 17 — Docker + deployment (single instance of everything)

```
ops/backend.dockerfile        one image for all backend services (amitesh252/quickduel-be:<sha>)
deploy/docker-compose.yml     the VM stack: redis, migrate (one-shot), http, gateway, matchmaker, game-server, worker
deploy/.env.example           what the VM's .env holds (CI writes the real one from GitHub secrets)
.github/workflows/deploy.yml  test -> build + push -> deploy over SSH -> check the public URLs
```

| Piece | Where |
| --- | --- |
| Postgres | Neon (managed). Services use the pooled URL, migrations the direct one |
| Redis | container in the stack, private, AOF on (not Upstash: the realtime servers' ~15 idle commands/s would cost ~$75/month there) |
| REST API | `https://games-http-be.amitesh.work` -> `http:4000` via the VM's shared Caddy (`proxy` network, alias `games-http`) |
| Gateway | `wss://games-ws-be.amitesh.work` -> `gateway:8080` (alias `games-ws`) |
| Frontend | Vercel project `games-client` (`https://games.amitesh.work`), deploys itself from `main`; needs `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL` |

## Image

`oven/bun:1.3.5-slim`, runs as `bun`. The client and tests workspaces are left out of the install (they add ~600 MB). Prisma client is generated at build time. Each compose service picks its app with `working_dir` + `bun src/main.ts`.

## Deploy order (every push to main that touches the backend)

1. `test`: full suite against Postgres + Redis service containers.
2. `build`: push `:latest` and `:<sha>`.
3. `deploy`: copy compose + a fresh `.env` (from secrets) to `~/games`, `docker compose pull && up -d --remove-orphans`. `migrate` runs `prisma migrate deploy` + the seed, then the services start; the job waits for `http` and `gateway` to be healthy.
4. Checks `/health` on both public URLs.

Rollback on the VM: set `GAMES_IMAGE_TAG` in `~/games/.env` to an older sha, `docker compose up -d` (the next CI deploy rewrites it).

## Local check

```bash
docker build -f ops/backend.dockerfile -t amitesh252/quickduel-be:local .
docker network create proxy
docker compose -p qd-test -f deploy/docker-compose.yml --env-file <env with GAMES_IMAGE_TAG=local> up -d --wait
```

## Gotcha: database connections from the VM

The VM is ~250 ms from Neon (us-east-2), and Docker has no IPv6 route. Bun's default "happy eyeballs" raced Neon's 3 IPv4 + 3 IPv6 addresses and abandoned each attempt after 250 ms, so 15-40% of new connections failed with `Connection terminated unexpectedly` / `ETIMEDOUT` (only on the VM; locally the round trip is shorter). `@repo/db` now sets `dns.setDefaultResultOrder("ipv4first")` and `net.setDefaultAutoSelectFamily(false)`: 20/20 on the VM. A new connection still takes ~1.7 s (TLS + auth over that distance); pooled ones are reused.
