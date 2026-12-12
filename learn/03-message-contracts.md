# Shared message contracts (zod schemas)

## 1. The problem

Six processes talk to each other: the browser, the gateway, the matchmaker, the game server, the worker and the HTTP API. Most of that talk is JSON strings over WebSockets, Redis pub/sub (publish/subscribe: a process publishes a message on a named channel and every subscriber of that channel receives it) and a job queue.

The naive approach: each process does `JSON.parse(raw)` and reads the fields it expects.

Where it breaks, with Riya (1000) playing Kabir (1030):

- The gateway sends `{ t: "ANSWER", d: { gid, qid, answer: "85" } }` with the answer as a *string*. The game server compares `"85" === 85` and Riya's correct answer is marked wrong. Nobody notices until players complain.
- Someone renames `uid` to `userId` in the matchmaker's `CREATE_ROOM` but forgets the game server. The game server reads `undefined` and creates a room with no players.
- A browser sends `{ t: "ANSWER" }` with no `d` at all. `msg.d.gid` throws, and if that error isn't caught, the process crashes for everyone on it.
- A typo, `"ANWSER"`, falls through every `switch` case and silently does nothing.

You need one definition of every message that every process imports, checked at runtime wherever data crosses a trust boundary (a point where data comes from somewhere you don't control).

## 2. The solution in one paragraph

`packages/validators` defines every message once, with **zod** (a library where you describe the shape of data once and get both a runtime check and a TypeScript type from it). Every message has the same envelope, `{ t: "TYPE", d: {...} }`, and each family of messages is a **discriminated union** (a union of object types told apart by one field, here `t`). Each process imports the schema for what it receives and runs `parseMessage(schema, raw)`, which returns the typed message or `null`. On `null` the message is dropped (and the browser gets `BAD_FRAME`). Because the types come from the same schemas, a renamed field is a compile error in every process at once.

## 3. How it works here

**Files and functions**

- `packages/validators/src/realtime.ts`:
  - `clientMessageSchema` (browser → gateway)
  - `gameServerMessageSchema` (→ game server)
  - `gatewayMessageSchema` (→ gateway)
  - `ServerFrame` (gateway → browser; a TypeScript type only)
  - `frame()`, `message()`, `parseMessage()`
  - `persistGameJobSchema` (game server → worker)
- `packages/validators/src/validator.ts` → `Validator.validate` for HTTP bodies (`auth.ts`, `friends.ts`, `games.ts`)
- Where messages are parsed:
  - `gateway-server/src/server.ts` → `onRawMessage` and `onBusMessage`
  - `game-server/src/game-server.ts` → `onBusMessage`
  - `worker/src/worker.ts` (job data)

**The channels and who checks what:**

```
browser ──clientMessageSchema──► gateway ──gameServerMessageSchema──► game server (gs:{id})
   ▲                               ▲  │                                   │
   └── ServerFrame (typed, built   │  └── gatewayMessageSchema ◄──────────┘ DELIVER / KICK (gw:{id})
       by our code, not parsed)    │
matchmaker ──gameServerMessageSchema (CREATE_ROOM)──► game server
game server ──persistGameJobSchema (BullMQ job)──► worker
```

**Key code** (`realtime.ts`):

```ts
const id = z.string().min(1).max(64);              // every id: non-empty, bounded length

export const clientMessageSchema = z.discriminatedUnion("t", [   // switch on "t"
  z.object({ t: z.literal("MM_SEARCH"), d: noData }),
  z.object({ t: z.literal("MM_CANCEL"), d: noData }),
  z.object({ t: z.literal("ANSWER"),
             d: z.object({ gid: id, qid: id, answer: z.number().finite() }) }), // a real number, not "85"
  z.object({ t: z.literal("PING"), d: noData }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;  // the TS type, for free

/** Parses JSON and validates it; null on any failure. */
export function parseMessage<S extends z.ZodType>(schema: S, raw: string): z.infer<S> | null {
  let json: unknown;
  try { json = JSON.parse(raw); } catch { return null; }          // not JSON
  const result = schema.safeParse(json);                          // wrong shape -> no throw
  return result.success ? result.data : null;
}

/** Serializes an internal (pub/sub) message; `d` must match the type for `t`. */
export function message<M extends { t: string; d: unknown }>(t: M["t"], d: Extract<M, { t: typeof t }>["d"]) {
  return JSON.stringify({ t, d });
}
```

**Using it** (`game-server.ts` → `onBusMessage`):

```ts
const msg = parseMessage(gameServerMessageSchema, raw);
if (!msg) { console.warn("[game-server] dropped invalid message"); return; }
this.handle(msg);   // inside, `switch (msg.t)` narrows `msg.d` to the right shape
```

**Why `ServerFrame` is not parsed:** frames to the browser are built by our own server code with `frame("QUESTION", {...})`, which is type-checked when it's compiled. The browser does `JSON.parse(...) as ServerFrame` (`apps/client/src/lib/realtime/client.ts`); it trusts the server.

## 4. Walkthrough: Riya's answer crosses three processes

1. Riya's browser sends `{"t":"ANSWER","d":{"gid":"7f3…","qid":"4","answer":85}}`.
2. The gateway: `parseMessage(clientMessageSchema, ...)` passes, and TypeScript knows `msg.d.answer` is a `number`.
3. The gateway publishes on `gs:gs-1`: `message<GameServerMessage>("ANSWER", { uid, gid, qid, answer, rxTs })`. If a developer forgets `rxTs`, it doesn't compile.
4. The game server: `parseMessage(gameServerMessageSchema, raw)` checks it again. That's not paranoia: anything with access to Redis could publish on `gs:gs-1`.
5. The game server publishes `DELIVER` frames on `gw:gw-1`. The gateway checks them with `gatewayMessageSchema` and forwards `d.frame` to Riya unchanged.
6. When the game ends, the game server adds a BullMQ job. The worker runs `persistGameJobSchema.safeParse(job.data)` before touching Postgres, and a bad shape fails at once with `UnrecoverableError` (no retries, `worker.ts`).

## 5. Edge cases and failure modes

- **Invalid JSON or the wrong shape from a browser.** `parseMessage` returns `null` → `ERROR BAD_FRAME` (`gateway-server/src/server.ts` → `onRawMessage`). Nothing throws.
- **An invalid message on Redis pub/sub.** It's logged and dropped (`onBusMessage` in both the gateway and the game server).
- **Extra fields.** By default, zod objects *strip* unknown keys rather than rejecting them. That lets a newer process add an optional field (crash takeover added `hop`) without older processes rejecting the message.
- **A new message type during a rolling deploy.** An old process doesn't know the new `t` and drops it as invalid. See Known issues.
- **Huge strings.** `id` is capped at 64 characters, and the gateway caps the whole frame at 2 KB before parsing (topic 2).
- **A bad job in the queue.** The worker fails it as unrecoverable instead of retrying it 5 times (`worker.ts`).

## 6. Trade-offs

- **Runtime checks on internal channels too.** It costs a few microseconds per message. In return, a bug in one process can't corrupt another, and anything else that can publish to Redis is treated as untrusted.
- **One envelope `{t, d}` everywhere.** It's easy to route and log. The cost is a little extra JSON compared with a binary format such as protobuf (a compact binary encoding with a schema). JSON is easier to debug, and at 10k duels the size doesn't matter.
- **Server frames are typed but not validated.** That saves bundling the realtime schemas' runtime into the browser for every frame. If the server sends something malformed, the client may break; that's a server bug either way.
- **No protocol version.** It's simpler, and since all backend processes deploy together from one image, mismatches are short-lived.

## 7. At 10x or 100x scale

- **Parsing cost.** zod parsing becomes measurable at very high message rates (hundreds of thousands per second per process). You'd profile it, and might move to a faster validator or a binary format on internal channels.
- **Versioning.** With many teams deploying separately, you need a version field or a schema registry (a service that stores every version of each message schema), and you'd need to keep old message types working until every process has upgraded.

## 8. Interview questions

1. **Why validate messages between your own services?** Internal channels like Redis pub/sub are open to anything with Redis access, and a bug in one service shouldn't crash another. Validating at every boundary keeps failures local.
2. **What's a discriminated union and why use one?** It's a union of shapes told apart by one literal field, here `t`. A `switch (msg.t)` then narrows `msg.d` to the right type, and the schema rejects unknown types.
3. **How do the TypeScript types and the runtime checks stay in sync?** The types are inferred from the zod schemas with `z.infer`, so there is only one source; changing a schema changes the type in every package that imports it.
4. **What happens when a browser sends garbage?** `parseMessage` returns `null`, the gateway sends `BAD_FRAME`, and nothing else runs. Nothing throws, so a bad client can't crash the process.
5. **How would you add a field without breaking a rolling deploy?** Make it optional; zod strips unknown keys by default, so old readers ignore it. New message types are harder: old readers drop them until they're upgraded.
6. **Why not validate server-to-client frames?** The server builds them with typed helpers, so the type check happens at compile time. Validating again in the browser would add cost and bundle size for little gain.

## 9. Build it yourself

Install zod in a scratch folder. Define a union of `PING` and `MOVE {x: int 0..9, y: int 0..9}`, write `parse(raw)` that returns the message or null, and a `handle(msg)` that switches on `t`.

```ts
import { expect, test } from "bun:test";
import { parse } from "./contract";
test("valid, wrong type, unknown type, not JSON, extra field", () => {
  expect(parse('{"t":"MOVE","d":{"x":3,"y":4}}')).toEqual({ t: "MOVE", d: { x: 3, y: 4 } });
  expect(parse('{"t":"MOVE","d":{"x":"3","y":4}}')).toBeNull();
  expect(parse('{"t":"JUMP","d":{}}')).toBeNull();
  expect(parse("not json")).toBeNull();
  expect(parse('{"t":"MOVE","d":{"x":1,"y":1,"z":9}}')).toEqual({ t: "MOVE", d: { x: 1, y: 1 } }); // stripped
});
```

## Known issues

- There's no protocol version. A new message type sent during a rolling deploy is dropped by processes still running the old code. This is fine while everything ships as one image at once (topic 24), but it would bite with separate deploys.
- The browser trusts server frames (`JSON.parse(...) as ServerFrame` in `apps/client/src/lib/realtime/client.ts`). A malformed frame could put the UI in a bad state instead of being rejected cleanly.
- `persistGameJobSchema` only allows `mode: "SPRINT_DUEL"`. The other modes in the database (`FASTEST_FINGERS_DUELS`, `MIND_SNAP_DUELS`) can't be saved yet.
