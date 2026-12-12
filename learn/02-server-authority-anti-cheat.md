# Server-authoritative play and anti-cheat

## 1. The problem

Arjun (1500) is losing to Meera (1480) and opens DevTools. What can he do?

A naive duel, where the browser holds the questions and counts the score, gives him everything:

- **Read the answers.** If the question object sent to the browser has an `answer` field, he just reads it.
- **Compute the answers.** If the browser gets the seed (the number that produces every question, see topic 1), he runs the same generator locally and knows all 200 answers before question 1 appears.
- **Fake the score.** If the browser reports "I got 40 correct", he sends 400.
- **Answer like a robot.** A script can answer 0 ms after each question arrives.
- **Replay and flood.** He sends the same correct answer 50 times, or 10,000 messages a second, to see whether something breaks or counts twice.
- **Send huge or broken messages** to crash the server.

"Server-authoritative" means the server holds the truth and the browser only sends *intentions* ("I think the answer is 85"). The browser never decides anything that matters.

## 2. The solution in one paragraph

The game server is the only place that knows the seed and the answers. The browser gets each question with no answer and no seed, one question at a time, and only after the previous one was answered correctly. The server checks every answer against its own copy, times it with its own clock, refuses answers faster than 150 ms, and ignores answers to a question the player isn't on. The gateway (the WebSocket server players connect to, see topic 5) drops oversized messages, drops anything over 10 messages per second per socket, and rejects anything that doesn't match the message schema. The score lives only in server memory and in the Redis snapshot.

## 3. How it works here

**Files and functions**

- `apps/matchmaker/src/matchmaker.ts` → `createRoom`: `seed: randomInt(1, MAX_SEED)`, chosen at random and *not* derived from the game id
- `apps/game-server/src/game-server.ts` → `toClientQuestion` (removes the seed and answer), `answer` (the stale-qid check)
- `packages/game-core/src/questions.ts` → `toPublicQuestion`, `checkAnswer`
- `packages/game-core/src/players.ts` → `submitAnswer`, `MIN_ANSWER_MS = 150`
- `apps/gateway-server/src/server.ts` → `onRawMessage` (size limit, rate limit, schema), `onMessage` case `"ANSWER"` (are you in this game?)
- `apps/gateway-server/src/lib/rate-limit.ts` → `TokenBucket`
- `packages/validators/src/realtime.ts` → `clientMessageSchema`, `ClientQuestion`

**Key code: what the client is allowed to see** (`game-server.ts`):

```ts
/** What the client may see of a question: no answer, no seed. */
function toClientQuestion(q: PublicQuestion): ClientQuestion {
  // id is the question *index*, not the game-core id `${seed}-${index}`,
  // because that id contains the seed.
  return { id: String(q.index), index: q.index,
           topOperand: q.topOperand, bottomOperand: q.bottomOperand, operator: q.operator };
}
```

**Key code: why the seed is random** (`matchmaker.ts` → `createRoom`):

```ts
// Random, not gameIdToSeed(gid): clients know the gid and the generator,
// so a gid-derived seed would let them compute every answer.
seed: randomInt(1, MAX_SEED),
```

game-core is public (it's in the repo, and parts run in the browser), so the generator is no secret. The only secret is the seed.

**Key code: the gateway's front door** (`gateway-server/src/server.ts` → `onRawMessage`):

```ts
const buf = toBuffer(data);
if (buf.byteLength > MAX_FRAME_BYTES) return;     // 2048 bytes: drop silently
if (!user.bucket?.take()) return;                 // over 10/s (burst 20): drop
const msg = isBinary ? null : parseMessage(clientMessageSchema, buf.toString("utf8"));
if (!msg) { send(user.ws, frame("ERROR", { code: "BAD_FRAME" })); return; }
serial(user.userId, msg.t, () => onMessage(user, msg) ...);  // in order, per user (topic 6)
```

The `WebSocketServer` is also created with `maxPayload: 64 * 1024`, so the `ws` library closes the socket on anything over 64 KB before this code runs.

**The token bucket** (`rate-limit.ts`): each socket starts with 20 "tokens". Every message takes one, and tokens refill at 10 per second, up to 20. A short burst (typing fast) is fine; a steady flood is cut to 10/s.

**The layers:**

```
browser ──► gateway: size ≤ 2 KB ─► 10/s bucket ─► zod schema ─► "is this your game?"
                                                                       │ ANSWER {gid,qid,answer}
                                                                       ▼
            game server: qid == current question? ─► game-core: LIVE? ≥150 ms? correct?
                                                                       │
                                     score updated in memory + snapshot to Redis
```

## 4. Walkthrough: Arjun tries every trick against Meera

1. **He reads the QUESTION frame.** It's `{gid, question: {id: "4", index: 4, topOperand: 56, bottomOperand: 27, operator: "+"}}`. There's no answer and no seed. Question 5 doesn't exist on his machine yet; the server sends it only after he answers 4 correctly.
2. **He tries to compute the seed from the game id.** It won't work: the seed came from `randomInt` in the matchmaker, not from the gid.
3. **His script answers instantly.** The answer reaches the game server 40 ms after the question was sent (network time included). `submitAnswer` sees `elapsed = 40 < 150` and refuses with `TOO_FAST`. The gateway forwards an `ERROR TOO_FAST` frame and the score doesn't change.
4. **He sends the same correct answer five times.** The first one moves him to question 5. The other four still say `qid: "4"`, and `answer` in the game server sees `qid !== String(player.qIndex)` and silently ignores them.
5. **He floods 500 messages in one second.** The first 20 use up the burst; after that only about 10 per second get through. The rest are dropped at the gateway, so the game server never sees them.
6. **He sends a 10 KB frame.** It's over 2048 bytes, so it's dropped without even being parsed.
7. **He sends an answer for someone else's game.** The gateway compares `user.gid` (set from his own `MATCH_FOUND`) with the `gid` in the message and replies `NOT_IN_GAME`.

The only score is the one in game-server memory, which Meera sees through `STATE` frames.

## 5. Edge cases and failure modes

- **Slow network.** The 150 ms is measured from when the server sent the question (`qStartedAt`) to when the answer is handled, so network delay counts toward it. A human on a laggy connection is never wrongly refused; a bot just has to wait 150 ms. See Known issues.
- **A wrong answer.** The player stays on the same question (`attempts++`, `wrong++`). Wrong answers count against them in the ranking, so guessing at random is penalised.
- **A schema-valid but silly answer, like `1e308`.** `z.number().finite()` accepts it; game-core simply finds it wrong.
- **A binary frame.** It's treated as invalid and gets `BAD_FRAME` (`isBinary ? null : ...`).
- **Two tabs to double the rate limit.** A new socket for the same user closes the old one (`UserManager.add`, and `KICK` across gateways, topic 5), so there is only one bucket per user.
- **The server's clock is the only clock.** The gateway attaches `rxTs`, but the game server judges time with its own `Date.now()` (`answer` passes `Date.now()` to `submitAnswer`). The client clock is only used for the countdown display (topic 14).

## 6. Trade-offs

- **One question at a time.** This leaks the least, but every correct answer costs a round trip before the next question appears. On a 100 ms connection that's about 0.1 s of dead time per question, the same for both players. Sending questions ahead would be faster but leak them.
- **A 150 ms floor instead of real bot detection.** It's trivial to implement and stops naive scripts. It won't stop a bot that waits 160 ms and answers perfectly. Real detection would look at timing patterns across many games.
- **Silent drops for size and rate limits.** Attackers get no feedback, and the server does no work. A legitimate client that hits the limit gets no error either (see Known issues).
- **The rate limit lives in gateway memory.** It costs no Redis call per message. It resets if the player reconnects, but reconnecting itself is slow and kicks the old socket.

## 7. At 10x or 100x scale

The checks are constant-time and per message, so they scale with the gateways. What changes at scale is the threat: with prizes or rankings, people write smarter bots. You would:
- record per-answer timings and flag accounts whose timing is too consistent or too fast across games
- add a per-IP connection limit at the load balancer
- move the rate limit to Redis if you need it to hold across reconnects

## 8. Interview questions

1. **What does server-authoritative mean in your game?** The game server holds the questions, answers and scores, and the client only sends attempts. Anything the client says is checked against the server's own state.
2. **Why isn't the seed derived from the game id?** The game id is sent to the client and the generator is public, so a derived seed would let a client compute every answer. A random seed that never leaves the server is the actual secret.
3. **How do you stop a bot from answering instantly?** Answers faster than 150 ms after the server sent the question are refused as `TOO_FAST`. It stops naive scripts; a smarter bot would need timing analysis to catch.
4. **What happens if the same answer arrives twice?** The second one names a question the player has already left, so the game server ignores it as stale. It can't score twice.
5. **How is flooding handled?** A token bucket per socket allows a burst of 20 and then 10 messages per second; extra messages are dropped at the gateway before they cost any Redis or game-server work.
6. **Why validate messages with a schema?** Any frame from a browser is untrusted input. zod checks the shape and types before any logic runs, so bad data gets `BAD_FRAME` instead of crashing a handler.
7. **What could still be cheated?** A bot that waits a human-like 200 ms and computes `a + b` locally would win. The defence there is behavioural detection, which isn't built.

## 9. Build it yourself

Write `bucket.ts` with a `TokenBucket(ratePerSec, burst)` class and `take(now): boolean`, plus `answerGuard(player, qid, now)` that returns `"STALE"`, `"TOO_FAST"` or `"OK"`.

```ts
import { expect, test } from "bun:test";
import { TokenBucket, answerGuard } from "./bucket";
test("burst then steady rate", () => {
  const b = new TokenBucket(10, 20, 0);
  let ok = 0; for (let i = 0; i < 100; i++) if (b.take(0)) ok++;
  expect(ok).toBe(20);              // burst
  expect(b.take(100)).toBe(true);   // 100 ms later: one token back
  expect(b.take(100)).toBe(false);
});
test("stale and too fast", () => {
  const p = { qIndex: 4, qStartedAt: 1000 };
  expect(answerGuard(p, "3", 5000)).toBe("STALE");
  expect(answerGuard(p, "4", 1100)).toBe("TOO_FAST");
  expect(answerGuard(p, "4", 1200)).toBe("OK");
});
```

## Known issues

- The 150 ms floor is the only bot defence. A script that waits about 160 ms and adds two numbers would beat any human, and there's no timing analysis or flagging.
- Over-size and over-rate frames are dropped without any reply. A legitimate but buggy client that hits the limit gets no signal and just sees its answer "do nothing".
- The rate limit is per socket in gateway memory. It doesn't limit how often a user can open new connections (each one authenticates and kicks the previous one); there is no per-IP or per-user connect limit.
