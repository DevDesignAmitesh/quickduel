# One image for every backend service (http, gateway, matchmaker, game-server, worker, migrate).
# The service is picked by the compose `command` (see deploy/docker-compose.yml).
#
#   docker build -f ops/backend.dockerfile -t quickduel-be .
FROM oven/bun:1.3.5-slim

WORKDIR /app

# Backend workspaces' package.json first, so `bun install` is cached until a dependency changes.
# The client and tests workspaces are dropped from the workspace list (they'd add ~600 MB:
# next, react...). Versions still come from bun.lock; only the dropped entries change in it.
COPY package.json bun.lock ./
COPY apps/game-server/package.json apps/game-server/
COPY apps/gateway-server/package.json apps/gateway-server/
COPY apps/http-backend/package.json apps/http-backend/
COPY apps/matchmaker/package.json apps/matchmaker/
COPY apps/worker/package.json apps/worker/
COPY packages/db/package.json packages/db/
COPY packages/game-core/package.json packages/game-core/
COPY packages/redis/package.json packages/redis/
COPY packages/validators/package.json packages/validators/
RUN bun -e 'const f="package.json",p=await Bun.file(f).json();p.workspaces=["apps/game-server","apps/gateway-server","apps/http-backend","apps/matchmaker","apps/worker","packages/db","packages/game-core","packages/redis","packages/validators"];delete p.devDependencies;await Bun.write(f,JSON.stringify(p))' \n '  && bun install'  && bun install bun install --ignore-scripts

COPY packages/db packages/db
COPY packages/game-core packages/game-core
COPY packages/redis packages/redis
COPY packages/validators packages/validators
COPY apps/game-server apps/game-server
COPY apps/gateway-server apps/gateway-server
COPY apps/http-backend apps/http-backend
COPY apps/matchmaker apps/matchmaker
COPY apps/worker apps/worker

# prisma.config.ts reads DATABASE_URL even for `generate`; the real one comes at runtime.
RUN cd packages/db && DATABASE_URL=postgresql://build:build@localhost:5432/build bunx prisma generate

ENV NODE_ENV=production
USER bun
