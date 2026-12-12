# Deployment: one image, compose on a VM, CI that tests first

## 1. The problem

There are six backend programs (HTTP API, gateway, matchmaker, game server, worker, plus database migrations), one Redis, one Postgres, and a frontend. Every push to `main` should reach production safely.

**Naive: SSH in, `git pull`, `bun install`, restart everything by hand.**
- Riya (1000) and Kabir (1030) are mid-duel when someone deploys a change that breaks the game server. There were no tests, so it went out broken.
- `bun install` on the server pulls slightly different package versions than the developer's laptop. "Works on my machine."
- The new code expects a database column the migration hasn't added yet. Every save fails for 10 minutes.
- Rolling back means remembering which commit was running before.

**Naive 2: six separate Docker images.** Six builds, six versions to keep in step, and shared packages (`game-core`, `redis`, `validators`) built six times.

## 2. The solution in one paragraph

GitHub Actions runs three jobs in order. **test** runs the full test suite against throwaway Postgres and Redis. **build** (only on `main`) builds **one Docker image** containing every backend service and pushes it to Docker Hub tagged `latest` and the 7-character commit sha. **deploy** copies `docker-compose.yml` and a freshly generated `.env` to the VM over SSH and runs `docker compose up -d`. Compose starts Redis, then a one-shot **migrate** container (apply migrations, seed game modes), and only if migrate exits successfully starts the five services, each the same image with a different start command. CI waits for the health checks and then checks the public URLs. Rolling back is one line: set `GAMES_IMAGE_TAG` to an older sha and run `docker compose up -d`.

## 3. How it works here

**Files**

- `.github/workflows/deploy.yml`: jobs `test` → `build` → `deploy`
- `ops/backend.dockerfile`: the single image (`oven/bun:1.3.5-slim`)
- `deploy/docker-compose.yml`: the production stack
- `packages/db/index.ts`: the IPv4-first fix for Neon
- Each service's `src/main.ts`: SIGTERM handling (graceful shutdown)

**What runs where:**

```
 GitHub Actions                       Docker Hub                    Hostinger VM
 ┌────────┐  ┌────────┐  push   ┌─────────────────────┐  pull  ┌───────────────────────────────┐
 │  test  │─►│ build  │────────►│ amitesh252/          │──────►│ caddy (own stack, 80/443)     │
 │pg+redis│  │1 image │         │ quickduel-be:latest  │       │  ├─ games-http:4000 ─► http   │
 └────────┘  └────────┘         │ quickduel-be:<sha7>  │       │  └─ games-ws:8080  ─► gateway │
      deploy: scp compose + .env, compose up -d ───────────────►│ matchmaker, game-server,      │
                                                                │ worker, redis (AOF, private)  │
 Vercel ◄── apps/client from main (separately)                  │ migrate (one-shot)            │
                                                                └──────────────┬────────────────┘
                                                                Neon Postgres (managed, ~250 ms away)
```

**Key code: one image, many services** (`deploy/docker-compose.yml`, shortened):

```yaml
x-service: &service
  image: amitesh252/quickduel-be:${GAMES_IMAGE_TAG:-latest}   # pinned sha from CI's .env
  restart: unless-stopped
  stop_grace_period: 15s                                      # SIGTERM, then 15 s before SIGKILL
x-after-setup: &after-setup
  redis:   { condition: service_healthy }
  migrate: { condition: service_completed_successfully }      # no service starts on a failed migration
services:
  redis:   { image: redis:7-alpine, command: ["redis-server", "--appendonly", "yes"] }
  migrate: { <<: *service, restart: "no", working_dir: /app/packages/db,
             command: ["sh", "-c", "bunx prisma migrate deploy && bun prisma/seed.ts"],
             environment: { DATABASE_URL: "${DIRECT_DATABASE_URL:-${DATABASE_URL}}" } }  # Neon: direct conn
  game-server: { <<: *service, working_dir: /app/apps/game-server,
                 command: ["bun", "src/main.ts"], depends_on: *after-setup }
  # http, gateway, matchmaker, worker: same pattern; http and gateway join the external "proxy" network
```

**Key code: the Neon connection fix** (`packages/db/index.ts`):

```ts
// Neon's hostname resolves to 3 IPv4 + 3 IPv6 addresses. The runtime races them and gives up
// on each after 250 ms; inside Docker (no IPv6 route), ~250 ms from the database, that dropped
// 15-40% of new connections. Try IPv4 first, one address at a time.
dns.setDefaultResultOrder("ipv4first");
net.setDefaultAutoSelectFamily(false);
```

**Secrets.** They live only in GitHub repository secrets (`DATABASE_URL`, `JWT_SECRET`, SSH key…). Each deploy writes a new `.env` on the VM with `umask 077` (readable only by its owner), and values containing a single quote are refused so the file can't be broken.

## 4. Walkthrough: a push to main, mid-duel

1. A push lands on `main` touching `apps/game-server`. (Changes only to `apps/client/**`, `specs/**` or `*.md` skip this workflow; Vercel deploys the client.)
2. **test**: Postgres 17 and Redis 7 start as service containers, then `bun install --frozen-lockfile` (exact versions from `bun.lock`), generate, migrate, seed, `bun run test`. If anything fails, nothing is built.
3. **build**: Buildx builds `ops/backend.dockerfile` for `linux/amd64` with a layer cache in GitHub Actions, and pushes `:latest` and `:a1b2c3d`.
4. **deploy**: writes `stack.env` (`GAMES_IMAGE_TAG=a1b2c3d`), copies it and the compose file to `~/games/new/`, then on the VM moves them into place, `compose pull`, `compose up -d --remove-orphans`.
5. Compose runs `migrate`; once it exits 0, it recreates the five services. Each old container gets **SIGTERM** first:
   - the game server releases its leases, stops its heartbeat, keeps serving for 2 s (topic 18);
   - the matchmaker deletes its leader lock (topic 12);
   - the gateway closes its sockets, and clients start reconnecting with backoff (topic 14).
6. Riya and Kabir's duel: there's only one game server, `gs-1`. The new `gs-1` container starts with the same node id, finds its own room index (`findOrphans`), and adopts g7 from the Redis snapshot (topic 18). Their clients reconnect, get `RESUME`, and continue. They lose a few seconds.
7. The script polls `compose ps` every 3 s for up to 3 minutes until `http` and `gateway` are healthy, prunes old images, then curls `https://games-http-be…/health` and `https://games-ws-be…/health`.
8. If something is wrong: on the VM, set `GAMES_IMAGE_TAG` to the previous sha in `.env` and run `docker compose up -d`.

## 5. Edge cases and failure modes

- **A failed migration.** `migrate` exits non-zero, the services keep waiting on `service_completed_successfully`, and the deploy script prints the migrate logs and fails the job.
- **Two pushes in quick succession.** `concurrency: games-backend-production` makes the second deploy wait for the first instead of running at the same time. Pull-request runs cancel older runs of the same PR.
- **Neon's pooled connection.** Migrations need a direct (non-pooler) connection, so `migrate` uses `DIRECT_DATABASE_URL` when it's set.
- **Redis restart.** AOF (`--appendonly yes`, on the `redis-data` volume) means live snapshots, leases, queues and BullMQ jobs survive.
- **Health checks.** `http` and `gateway` have `/health` checks run through `bun -e "fetch(...)"`, because the slim image has no curl. The matchmaker, game server and worker have none: if they crash-loop, the deploy still reports success.
- **No host ports.** Only Caddy (a separate stack) is public, and Redis is reachable only inside the Docker network.

## 6. Trade-offs

- **One VM with compose instead of Kubernetes.** Cheap, understandable and enough for a 10k-duel project. One machine is a single point of failure, and every deploy restarts every service, briefly disconnecting all players.
- **One image for every service.** One build, one version, shared packages compiled once. The image includes code each service doesn't need (small for bun).
- **Managed Postgres (Neon), self-hosted Redis.** No database administration and free backups, but the database is about 250 ms away and a new connection takes over a second, which is why the save path is async (topic 19) and reads are cached (topic 23).
- **Pinned image tags in `.env`.** Rollback is trivial and reproducible. There's no automatic rollback on failed health checks.
- **Tests before build.** Every deploy pays for the full suite (Postgres and Redis integration tests), but broken code never ships.

## 7. At 10x or 100x scale

- **Several VMs.** You'd move to several VMs behind a load balancer (or Kubernetes), with several gateways and game servers. The code is already built for this (topics 5, 7, 13, 18): stateless gateways, ring routing, leases.
- **Rolling deploys.** You'd replace one instance at a time so players move between instances instead of everyone disconnecting at once.
- **Managed Redis.** Managed Redis with replication, or Redis Cluster with hash tags (topics 10, 17).
- **Observability.** Metrics and alerts (queue depth, failed jobs, wait times, lease takeovers), instead of `docker compose logs`.

## 8. Interview questions

1. **Why one Docker image for all the backend services?** They share most of their code (game-core, redis, validators). One image means one build, one version tag and no risk of mismatched versions between services; compose picks the service by its start command.
2. **How do you stop a bad migration from breaking production?** Migrations run in a one-shot container before any service starts. If it fails, the services never start with the new image, and CI fails with the migration logs.
3. **How do you roll back?** Each image is tagged with its commit sha, and the VM's `.env` pins the tag. Change it to the previous sha and run `docker compose up -d`.
4. **What happens to live duels during a deploy?** Services get SIGTERM and shut down gracefully. The restarted game server, with the same node id, adopts its rooms from Redis snapshots, and clients reconnect and resume within a few seconds.
5. **Why did connections to Neon fail from the VM, and how was it fixed?** The runtime raced IPv4 and IPv6 addresses with a 250 ms cutoff each, and Docker had no IPv6 route while the database was about 250 ms away. Forcing IPv4-first and turning off the race fixed the 15–40% connection failures.
6. **Where do secrets live?** Only in GitHub secrets. Each deploy writes a new `.env` on the VM, readable only by its owner, so nothing secret is in the repository or the image.

## 9. Build it yourself

Make a scratch folder with two tiny bun services (`a` serves `/health`, `b` logs every second), one Dockerfile, and a compose file with a one-shot `setup` service that must succeed first.

```yaml
# docker-compose.yml
x-svc: &svc { image: scratch-app:${TAG:-dev} }
services:
  setup: { <<: *svc, command: ["bun", "setup.ts"], restart: "no" }   # exit 1 to test failure
  a: { <<: *svc, command: ["bun", "a.ts"], depends_on: { setup: { condition: service_completed_successfully } },
       healthcheck: { test: ["CMD", "bun", "-e", "fetch('http://localhost:3000/health').then(r=>process.exit(r.ok?0:1))"] } }
  b: { <<: *svc, command: ["bun", "b.ts"], depends_on: { setup: { condition: service_completed_successfully } } }
```

Test (a shell script): `docker build -t scratch-app:v1 . && TAG=v1 docker compose up -d`, then `curl -f localhost:3000/health`. Then make `setup.ts` exit 1, build `v2`, and run `TAG=v2 docker compose up -d`: check that `a` and `b` stay on v1 (`docker compose ps`) and that `setup` shows `Exited (1)`.

## Known issues

- `ops/backend.dockerfile` line 22 is garbled: after the `bun -e '…'` script it reads `\n '  && bun install'  && bun install bun install --ignore-scripts`. The shell runs `bun install bun install --ignore-scripts`, which most likely tries to *add* packages named `bun` and `install` instead of only installing the lockfile. If CI's builds are passing, it's worth checking what that line actually did to the image.
- The HTTP API (`apps/http-backend/src/main.ts`) has no SIGTERM handler. On deploy, in-flight requests are cut off when the container stops.
- Only `http` and `gateway` have health checks. A crash-looping matchmaker, game server or worker doesn't fail the deploy.
- Every deploy restarts all services on the single VM, including the only gateway, so every connected player is disconnected and reconnects.
- There's no automatic rollback: if the public URL check fails, the new version stays running until someone changes `GAMES_IMAGE_TAG` by hand.
- Redis has no `maxmemory` limit, and the cache shares it with live game state (topic 23).
