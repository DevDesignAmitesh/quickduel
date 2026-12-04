FROM oven/bun:1

WORKDIR /usr/src/app

# Every workspace's package.json (relative paths: they must land in /usr/src/app,
# not the image root), so `bun install` installs the locked dependencies.
COPY package.json bun.lock ./
COPY apps/client/package.json apps/client/package.json
COPY apps/http-backend/package.json apps/http-backend/package.json
COPY apps/ws-backend/package.json apps/ws-backend/package.json
COPY packages/bullmq/package.json packages/bullmq/package.json
COPY packages/common/package.json packages/common/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/eslint-config/package.json packages/eslint-config/package.json
COPY packages/redis/package.json packages/redis/package.json
COPY packages/types/package.json packages/types/package.json
COPY packages/typescript-config/package.json packages/typescript-config/package.json
COPY packages/ui/package.json packages/ui/package.json

RUN bun install

COPY . .

ENV NODE_ENV=production
ENV DOCKER_CONTAINER=true

# ensure executable inside linux
RUN chmod +x /usr/src/app/http-entry.sh

EXPOSE 4000

ENTRYPOINT ["/usr/src/app/http-entry.sh"]
