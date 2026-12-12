# Auth: passwords, JWT, and the WebSocket upgrade

## 1. The problem

Meera (1480) signs up, logs in, and opens the game. Two different servers need to know it's really her: the HTTP API (profile, friends, results) and the WebSocket gateway (matchmaking and play).

A beginner might:

1. **Store passwords as plain text** in the `user` table. One database leak and every password is public, including the ones people reuse on other sites.
2. **Use a session id in a server's memory** ("session 8f3a belongs to Meera"). It works for one server. With two gateways and one HTTP API, every server needs that memory, so you end up with a shared session store and a lookup on every request.
3. **Let the WebSocket connect first, then ask "who are you?"** in the first message. Until that message arrives, an anonymous socket holds memory and a slot on the server. An attacker can open 50,000 of them without ever logging in.
4. **Look the user up in Postgres on every WebSocket connect** to get their username. During a busy minute, with 2,000 people reconnecting after a deploy, that's 2,000 database queries just to say hello.

## 2. The solution in one paragraph

Passwords are stored as **bcrypt hashes** (bcrypt is a deliberately slow one-way function: you can check a password against a hash, but you can't turn the hash back into the password). On login the API signs a **JWT** (JSON Web Token: a small JSON payload plus a signature made with a secret key, so any server with the key can check it wasn't changed). The payload is `{ userId, username }`, and the token lasts 7 days. The browser sends it as `Authorization: Bearer <token>` to the API, and as `?token=bearer <token>` in the WebSocket URL, because browsers can't set headers on a WebSocket. The gateway checks the token **during the HTTP upgrade** (the moment an HTTP request asks to become a WebSocket), before the socket exists. Because the username is inside the token, connecting needs no database query.

## 3. How it works here

**Files and functions**

- `apps/http-backend/src/lib/password.ts` → `hashPassword`, `comparePassword` (bcrypt, 10 rounds)
- `apps/http-backend/src/services/auth.service.ts` → `authService.register` (picks a username from the email), `authService.login`
- `apps/http-backend/src/lib/jwt.ts` → `generateToken`, `verifyToken`
- `apps/http-backend/src/middlewares/auth.ts` → `auth` (the Bearer header), `currentUserId`
- `apps/gateway-server/src/lib/jwt.ts` → `tokenFromUrl`, `verifyToken` (requires `username`)
- `apps/gateway-server/src/server.ts` → `authenticate`, `server.on("upgrade")`, `reject`
- `apps/client/src/lib/realtime/client.ts` → `open` (builds the URL), `tokenHasUsername`; `apps/client/src/providers/realtime-provider.tsx` (logs out old tokens)
- `packages/validators/src/auth.ts` → `registerSchema` (password 8–72 characters), `loginSchema`

**Tables:** `user` (`email` unique, `username` unique, `password_hash`).

**Key code: auth before the socket exists** (`gateway-server/src/server.ts`):

```ts
server.on("upgrade", (req, socket, head) => {
  socket.on("error", () => socket.destroy());
  const user = authenticate(req);                       // reads ?token=, checks the signature
  if (!user) return reject(socket, 401, "Unauthorized"); // the socket is never upgraded
  wss.handleUpgrade(req, socket, head, (ws) => {        // only now does a WebSocket exist
    onConnection({ ...user, ws, GATEWAY_NODE_ID: nodeId,
                   bucket: new TokenBucket(RATE_PER_SEC, RATE_BURST) });
  });
});
```

**Key code: the gateway insists on a username** (`gateway-server/src/lib/jwt.ts`):

```ts
const decoded = jwt.verify(token, env.JWT_SECRET);       // throws if forged or expired
if (typeof decoded === "object" &&
    typeof decoded.userId === "string" &&
    typeof decoded.username === "string")                // old tokens had no username
  return { userId: decoded.userId, username: decoded.username };
return null;
```

**The flow:**

```
Browser                 HTTP API (Express)                 Postgres
  │ POST /auth/login ──► findByEmail ───────────────────────►│
  │                      bcrypt.compare(password, hash)       │
  │ ◄── token = sign({userId, username}, SECRET, 7d)          │
  │
  │ GET /profile/meera  Authorization: Bearer <token> ──► auth(): verify → req.user
  │
  │ ws://gw/?token=bearer <token> ──► gateway "upgrade": verify → handleUpgrade → socket
  │                                   (no database query: the username is in the token)
```

## 4. Walkthrough: Meera signs up and plays

1. `POST /api/v1/auth/register` with `{ email: " Meera@Mail.com ", password: "correcthorse" }`. `registerSchema` trims and lowercases the email first, then checks its format and that the password is 8–72 characters. bcrypt only uses the first 72 bytes, hence the maximum.
2. `register` finds no user with that email. `hashPassword` takes about 50–100 ms on purpose. `pickUsername("meera@mail.com")` gives `meera`; if that's taken, `meera_k3f9q2`.
3. Two people sign up with the same email at the same moment. Both pass the "exists?" check, but one insert hits the unique constraint (Prisma error `P2002`). `register` catches it and answers "email already exists" instead of crashing.
4. `POST /auth/login`. `comparePassword` matches, and `generateToken({ userId, username: "meera" })` returns a JWT that expires in 7 days.
5. The browser stores the token in `localStorage` (key `token`) and connects to `wss://…/?token=bearer%20eyJ…`.
6. The gateway's `authenticate` → `tokenFromUrl` accepts `bearer` in any letter case, with the space sent as `%20` or `+`. `verifyToken` checks the signature and the expiry, and the username is present, so the socket opens and the gateway sends `CONNECTED { username: "meera" }`.
7. Someone tries to connect with a made-up token. `jwt.verify` throws, `authenticate` returns `null`, and `reject` writes `401` and closes the TCP connection. No WebSocket, no `UserManager` entry, no Redis write.

## 5. Edge cases and failure modes

- **A token from before usernames were added.** The gateway rejects it. The client checks first (`tokenHasUsername`) and logs the user out so they log in again (`realtime-provider.tsx`).
- **An expired token mid-game.** It's only checked at connect time, so an open socket keeps working. The next reconnect fails and the user must log in.
- **A changed `JWT_SECRET`.** Every token fails at once and everyone is logged out. The CI file says so next to the secret (`.github/workflows/deploy.yml` header).
- **Bun drops the 401 body.** Under Bun's `node:http`, anything written to the socket in the `upgrade` handler is lost, so the client sees a bare close instead of a 401 (spec 14, Learnings). It's still never upgraded.
- **The user was deleted but their token is still valid.** HTTP calls go through `profileService.whoami`, which returns 403 "user not found". The gateway doesn't check the database, so the socket would connect. Any game they finished would then fail to save, because the worker checks that both users exist (topic 19).

## 6. Trade-offs

- **JWT (stateless) instead of server sessions.** Any server checks a token with one HMAC (a keyed hash used as a signature) and no shared store; that's why gateways can be added freely. The cost is that you can't revoke one token before it expires: logout only deletes it in the browser.
- **The username in the token.** It saves a database query on every connect. If a user could rename themselves, old tokens would carry the old name for up to 7 days. There's no rename feature today.
- **The token in the URL.** It's the only way to send it from a browser WebSocket without a cookie. URLs can end up in proxy and server access logs. Alternatives: a short-lived one-time "ticket" fetched over HTTP, or a cookie.
- **Checking during the upgrade.** Unauthenticated clients cost almost nothing. It needs the `noServer` mode of `ws` and a little manual HTTP handling.
- **bcrypt with cost 10.** That's about 100 ms per login on purpose, which makes stolen hashes slow to crack. argon2 is the modern alternative; bcrypt is fine here.

## 7. At 10x or 100x scale

- **Login CPU.** bcrypt is CPU-heavy, so login throughput is limited by CPU on the API. At 100x you'd scale the API horizontally (it's stateless) and rate-limit login attempts.
- **Revocation.** You'd want short-lived access tokens (15 minutes) plus refresh tokens, or a revocation list in Redis, so a stolen token can be cut off.
- **Signing keys.** You'd rotate keys with a key id (`kid`) in the token header, so changing the secret doesn't log everyone out.

## 8. Interview questions

1. **Why bcrypt and not SHA-256 for passwords?** SHA-256 is designed to be fast, so attackers can try billions of guesses a second. bcrypt is deliberately slow and salted (a random value mixed into each hash), so each guess is expensive and identical passwords get different hashes.
2. **Why a JWT instead of sessions?** The gateways and the API all need to know who you are. A signed token lets each check it independently with no shared session store or database call.
3. **How do you authenticate a WebSocket when browsers can't set headers?** The token goes in the URL query, and the gateway verifies it in the HTTP upgrade handler before accepting the socket, so unauthenticated clients never get a connection.
4. **Why put the username in the token?** The gateway needs it for `CONNECTED`, the matchmaker and the online list. Carrying it in the signed token avoids a Postgres query on every connect.
5. **What's the weakness of JWTs?** They can't be revoked before they expire without adding back a server-side check. Logout here only forgets the token in the browser, and a stolen token works for up to 7 days.
6. **What happens if two people register the same email at the same time?** Both pass the existence check, but the unique constraint lets only one insert succeed. The service catches the violation and returns "email already exists".
7. **Why limit passwords to 72 characters?** bcrypt ignores everything after 72 bytes. Without the limit, two long passwords that share their first 72 bytes would both work.

## 9. Build it yourself

Use `jsonwebtoken` and Node's `http` plus `ws`. Write a server that verifies `?token=` in the `upgrade` event and rejects bad tokens before `handleUpgrade`.

```ts
import { expect, test } from "bun:test";
import jwt from "jsonwebtoken";
import WebSocket from "ws";
import { start } from "./server"; // start(port, secret) -> close()
test("valid token connects, forged one never does", async () => {
  const close = await start(9123, "s3cret");
  const good = jwt.sign({ userId: "u1", username: "meera" }, "s3cret");
  const bad = jwt.sign({ userId: "u1", username: "meera" }, "wrong");
  const open = (t: string) => new Promise<boolean>((res) => {
    const ws = new WebSocket(`ws://localhost:9123/?token=bearer ${t}`);
    ws.on("open", () => { ws.close(); res(true); });
    ws.on("error", () => res(false)); ws.on("unexpected-response", () => res(false));
  });
  expect(await open(good)).toBe(true);
  expect(await open(bad)).toBe(false);
  close();
});
```

## Known issues

- Login says "email not found, please register" (403) for an unknown email and "invalid password" (401) for a wrong password (`auth.service.ts` → `login`). That tells an attacker which emails have accounts (user enumeration).
- There's no rate limit on `POST /auth/login` or `/auth/register` (`app.ts` has only CORS and a JSON size limit), so password guessing is limited only by bcrypt's speed.
- Tokens can't be revoked. They last 7 days (`JWT_EXPIRES_IN: "7d"`), and logout only clears `localStorage`.
- The WebSocket token travels in the URL query string, which can appear in proxy or access logs.
- The token is kept in `localStorage`, which any script injected through an XSS bug could read.
- An open socket outlives its token's expiry, because the token is only checked at the handshake.
