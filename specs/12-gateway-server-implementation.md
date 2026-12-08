# 12 — gateway server implementation

Implements `11-init-gateway-server.md` in `apps/gateway-server`.

## Run

```bash
bun run db:up            # postgres + redis
bun run gateway:dev      # ws on :8080
```

Connect: `ws://localhost:8080?token=bearer <jwt>` (token from `POST /api/v1/auth/login`).

Env (root `.env`):

| Var | Notes |
| --- | --- |
| `GATEWAY_NODE_ID` | required, unique per node (dev: `gateway-1`) |
| `GATEWAY_PORT` | default `8080` |
| `JWT_SECRET`, `DATABASE_URL`, `REDIS_URL` | shared with http-backend |

## Layout

```
apps/gateway-server/src
  main.ts         boot: listen, register node in redis, graceful shutdown (SIGINT/SIGTERM)
  server.ts       createGatewayServer(nodeId): http server + ws (noServer), auth on upgrade, ping/pong
  users.ts        UserManager: in-memory Map<userId, { userId, username, ws, GATEWAY_NODE_ID }>
  registry.ts     NodeRegistry: redis presence + heartbeat
  lib/env.ts      env vars
  lib/jwt.ts      verifyToken, tokenFromUrl
packages/redis/src/keys.ts   gatewayKeys, gatewayTtl
packages/tests/gateway-server  unit.test.ts (no infra), server.test.ts (db + redis)
```

## What's done

- **Auth before handshake:** `server.on("upgrade")` reads `?token=bearer <jwt>` (any case, space as `%20`/`+`), verifies the JWT, loads `{ id, username }` from Postgres. Bad/missing token or unknown user → `HTTP 401`, no socket. DB error → `500`.
- **In-memory users:** keyed by `userId` (added to the spec's `{ username, ws, GATEWAY_NODE_ID }`). A second connection of the same user closes the old one with code `4000`; the old socket's `close` handler can't evict the new one (`remove(userId, ws)` checks identity).
- **On connect** the client receives `{ type: "connected", data: { username, nodeId } }`.
- **Redis node registry:**
  - `gateway:node:<id>` → JSON `{ nodeId, port, pid, connections, startedAt, lastSeen }`, `EX 15`, refreshed every 5s.
  - `gateway:nodes` → set of node ids (may hold stale ids; a node is alive only while its `node` key exists).
  - Removed on graceful shutdown; a crashed node expires on its own. Startup exits if redis is unreachable.
- **Dead sockets:** ping every 30s, terminate if no pong since the last ping.
- **`GET /health`** → `{ status, nodeId, connections }`; other HTTP paths → `426`.
- Root scripts: `gateway:dev`, `gateway:start`.

## Decisions

- Auth on the HTTP upgrade (not after connect) so unauthenticated clients never hold a socket.
- Fresh DB lookup per connection (no cache) — connects are rare; revisit if it becomes hot.
- Last connection wins for duplicate logins (simplest for reconnects / new tabs).
- Duplicate `GATEWAY_NODE_ID` across live nodes is not detected — the later one overwrites the record. Keep ids unique per deployment.
- Registry key names live in `@repo/redis` so matchmaking / other services can read live nodes.

## Learnings

- **`ws` server works under Bun** with `noServer` + `handleUpgrade`, including an `await` (auth) before upgrading.
- **Bun's `ws` client doesn't emit `unexpected-response`**, and Bun's `node:http` client can't read a refused upgrade either (`socket closed unexpectedly`). Tests send a raw upgrade over `node:net` and parse the status line (`upgradeStatus()` in `server.test.ts`).
- Check `socket.destroyed` after async auth — the client may have left.
- ioredis `multi().exec()` doesn't reject on per-command errors; fine for heartbeats, check results if it ever matters.
- Bash heredoc → Python → `"\\r\\n"` got turned into real newlines in a TS file; build such strings with `[...].join("\r\n")`.

## Not done / next

- No message protocol yet (only the `connected` event); incoming messages are ignored.
- No cross-node routing: users on node A can't be reached from node B. Next step: store `user → nodeId` in redis and use pub/sub per node channel.
- Integration tests (`server.test.ts`) not yet run — need `bun run db:up`.
- `GATEWAY_NODE_ID` uniqueness check (e.g. `SET NX` on startup) if multiple nodes get deployed.
