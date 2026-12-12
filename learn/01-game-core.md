# game-core: rooms, seeded questions, running totals

## 1. The problem

A duel is short: 60 seconds, two players, and as many sums as you can answer. Riya (rating 1000) plays Kabir (1030).

A beginner's first try usually looks like this:

- Make a list of 100 questions with `Math.random()` when the game starts.
- Send the whole list to both browsers.
- Let each browser count its own score and report it at the end.

It breaks in three places:

1. **Cheating.** The browser now holds every question, and it can work out every answer. Kabir opens DevTools, reads the list, and "answers" 100 questions in 60 seconds. The server has no way to know.
2. **Memory and restarts.** The questions were random, so they exist only in that one server's memory. If you need the same questions again (after a crash, for a replay, or in a test), they are gone.
3. **Arguments about the result.** If each browser counts its own score, who decides the winner? If both have 12 correct, is it a draw? What if Riya had 12 correct and 0 wrong, and Kabir had 12 correct and 5 wrong?

You need one place, on the server, that owns the rules: what a room is, which question each player is on, how a score is counted, and who wins.

## 2. The solution in one paragraph

`packages/game-core` is a small library with no network and no database. It keeps **rooms** (one per live game) in memory. Each room has a **seed**: a number that, fed to a **pseudo-random number generator** (PRNG: an algorithm that produces numbers that look random but are fully decided by the starting seed), produces the same questions every time. Question number N is computed from `(seed, N)` alone, so it can be rebuilt anywhere. Each player has a **running total** (correct, wrong, attempts, time spent) that is updated on every answer, so the result is always ready. The room is a tiny **state machine** (a thing that can only be in one of a few named states, with fixed rules for moving between them): `LIVE`, then `ENDED`, and never back.

## 3. How it works here

**Files and functions**

- `packages/game-core/src/random.ts` → `mulberry32` (the PRNG), `randInt`, `hashString`, `gameIdToSeed`, `MAX_SEED`
- `packages/game-core/src/questions.ts` → `generateQuestion`, `solve`, `checkAnswer`, `toPublicQuestion`, `QuestionManager`
- `packages/game-core/src/rooms.ts` → `RoomManager.createRoom`, `restoreRoom`, `isOver`, `endExpiredRooms`, `endRoom`, `getStandings`, `compareScores`
- `packages/game-core/src/players.ts` → `PlayerManager.join`, `submitAnswer`, `leave`, `MIN_ANSWER_MS`
- `packages/game-core/src/types.ts` → `Room`, `Player`, `Score`, `Standings`

**Storage:** none. game-core only holds memory. The game server saves rooms to Redis (topic 17).

**The state of one room** (`types.ts`):

```ts
type Room = {
  id: string;        // the game id (a UUID)
  seed: number;      // decides every question
  endAt: number;     // absolute end time in ms; not "60 seconds left"
  status: "LIVE" | "ENDED";
  players: Record<string, Player>;
};
type Player = {
  qIndex: number;        // question the player is on now: 0, 1, 2, ...
  qStartedAt: number;    // when that question was sent (for the too-fast check)
  attempts: number;      // wrong tries on the current question
  correct: number; wrong: number; totalAttempts: number;
  sumAnswerMs: number;   // total time on correct answers (the tie-breaker)
  fastestAnswerMs: number;
  connected: boolean;
};
```

**Key code: one question from (seed, index)** (`questions.ts` → `generateQuestion`):

```ts
const INDEX_STRIDE = 7919; // a prime: spreads the streams apart

export function generateQuestion(seed, index, operators = DEFAULT_OPERATORS) {
  // A fresh PRNG per question, seeded from seed + index * stride.
  // So question 37 never depends on questions 0..36 having been made first.
  const rand = mulberry32(seed + index * INDEX_STRIDE);
  const operator = operators[Math.floor(rand() * operators.length)] ?? "+";
  // ... picks two numbers 10..99 for "+" (subtraction never goes negative,
  //     division always divides exactly) ...
  return { id: `${seed}-${index}`, index, seed, topOperand: top,
           bottomOperand: bottom, operator, answer: solve(top, bottom, operator) };
}

// The answer is recomputed from the operands, never read from a stored field.
export function checkAnswer(q, submitted) {
  return solve(q.topOperand, q.bottomOperand, q.operator) === submitted;
}
```

`DEFAULT_OPERATORS` is `["+"]`. The sprint duel only uses addition today; the generator supports `- * /` too.

**Key code: one answer updates the running totals** (`players.ts` → `submitAnswer`):

```ts
if (this.rooms.isOver(room, now)) return { ok: false, reason: "GAME_ENDED" };
const elapsed = now - player.qStartedAt;
if (elapsed < MIN_ANSWER_MS) return { ok: false, reason: "TOO_FAST" }; // 150 ms
player.totalAttempts++;
const question = this.questions.getQuestion(room.seed, player.qIndex);
if (!checkAnswer(question, answer)) {
  player.wrong++; player.attempts++;          // wrong: stay on the same question
  return { ok: true, correct: false, ... };
}
player.correct++;
player.sumAnswerMs += elapsed;                // running total for the tie-break
player.fastestAnswerMs = Math.min(player.fastestAnswerMs, elapsed);
player.qIndex++; player.qStartedAt = now;     // move to the next question
```

**Who wins** (`rooms.ts` → `compareScores` and `getStandings`): more correct answers first, then fewer wrong ones, then less total time. It's a **draw** if the top two have the same correct *and* the same wrong count. Time breaks ties in the ranking, but it never turns a draw into a win.

**The state machine:**

```
createRoom()                  isOver(now >= endAt) / endExpiredRooms() / endRoom()
   │                                          │
   ▼                                          ▼
 LIVE ───────────────────────────────────▶ ENDED   (no way back)
  join / submitAnswer / leave work          join → GAME_ENDED, submitAnswer → GAME_ENDED
```

## 4. Walkthrough: Riya and Kabir play three questions

1. The matchmaker picks a random seed, say `918273`. The game server calls `createRoom({ id, seed: 918273, durationMs: 60000, now: T })`, so `endAt = T + 60000` and `status = LIVE`.
2. `join(gid, "riya", T)` and `join(gid, "kabir", T)` each add a `Player` with `qIndex 0`, `qStartedAt T`.
3. Both get question 0: `mulberry32(918273 + 0*7919)` gives, for example, `47 + 38`. The answer `85` stays on the server; `toPublicQuestion` strips it before anything is sent.
4. At T+2100 ms Riya sends `85`. `elapsed = 2100 ≥ 150`, so it's checked. It's correct: `correct 1`, `sumAnswerMs 2100`, `qIndex 1`, `qStartedAt T+2100`. Question 1 comes from `mulberry32(918273 + 7919)`.
5. At T+2400 ms Kabir sends `84`. Wrong: `wrong 1`, `attempts 1`, still on question 0. At T+3500 he sends `85`: `correct 1`, `sumAnswerMs 3500`.
6. At T+60000 the game server's ticker calls `endExpiredRooms(now)`. The room becomes `ENDED`. If both ended with 9 correct and 1 wrong, `getStandings` returns `winnerId: null` (a draw), and the ranking puts the player with less `sumAnswerMs` first.

## 5. Edge cases and failure modes

- **An answer after the end time but before the ticker runs.** `submitAnswer` calls `isOver(room, now)`, which flips the room to `ENDED` on the spot (`rooms.ts` → `isOver`). The answer is refused with `GAME_ENDED`. This side effect caused a real bug, covered in topic 15.
- **The same answer arrives twice.** game-core would count it as a second attempt on the next question. The game server stops this first: it ignores an `ANSWER` whose `qid` is not the player's current `qIndex` (`apps/game-server/src/game-server.ts` → `answer`, the `qid !== String(player.qIndex)` line).
- **A third player tries to join.** `join` returns `ROOM_FULL` once `MAX_PLAYERS` (2) is reached (`players.ts` → `join`).
- **Rejoining.** `join` for a player already in the room only sets `connected = true` and returns their current question. Their score is kept.
- **A room rebuilt from JSON.** `JSON.stringify(Infinity)` is `null`, so `fastestAnswerMs` would come back as `null`. `restoreRoom` turns it back into `Infinity` (`rooms.ts` → `restoreRoom`).
- **Memory for questions.** `QuestionManager` caches questions per seed and only creates the next one when needed. `deleteRoom` frees a seed's questions once no room uses it.

## 6. Trade-offs

- **Seeded questions instead of a stored list.** There's nothing to store: two numbers rebuild any question on any machine. The cost is that the seed is a secret. Anyone who has it can compute every answer, so the seed must never reach the browser (topic 2).
- **Running totals instead of an answer log.** Updating counters on each answer makes the result instant, and the snapshot stays small. You lose the full history, so you can't replay a game answer by answer or audit timings later.
- **An absolute `endAt` instead of a countdown.** Every process (the game server, the API's result page, a server taking over after a crash) agrees on when the game ends, with no timer to keep in sync.
- **Singletons (`getInstance`).** These are simple for one game server per process. The constructors were made public for crash-takeover tests that run two servers in one process.

## 7. At 10x or 100x scale

game-core itself is cheap: one duel is a few hundred bytes and a few additions per answer. At 100x (about 1 million concurrent duels), the limits are elsewhere: memory per game server and how fast Redis takes snapshot writes. The `QuestionManager` cache would be the first thing in game-core to watch; generating a question is cheap enough that you could drop the cache entirely. A game log (an event-sourced design) would only be worth adding if you need replays or anti-cheat analysis.

## 8. Interview questions

1. **Why use a seeded PRNG instead of `Math.random()`?** The same seed always gives the same questions, so any server can rebuild a game, tests are repeatable, and nothing has to be stored. `Math.random()` can't be replayed.
2. **Why seed each question from `seed + index * 7919` instead of drawing numbers in sequence?** It makes question N independent of how many questions were made before. Any question can be built directly, for example after a crash, without generating 0 to N−1 first.
3. **How is the winner decided?** More correct answers, then fewer wrong ones; equal correct and wrong is a draw. Total answer time only orders the ranking, so a fast but tied player doesn't "win" a draw.
4. **Why store `endAt` and not "time left"?** "Time left" changes every millisecond and has to be kept in sync. A fixed end time is the same everywhere and survives restarts.
5. **Why does `checkAnswer` recompute the answer instead of comparing with `question.answer`?** It avoids trusting a stored value that could be stale or tampered with; the operands are the truth.
6. **What does "state machine" mean for a room?** A room is `LIVE` or `ENDED`, and it can only move from `LIVE` to `ENDED`. Every action checks the state first, so nothing can score after the end.

## 9. Build it yourself

In a scratch folder, write `game.ts` with:

- `prng(seed)` (copy mulberry32), `question(seed, i)` that returns `{a, b, answer}` for two numbers 10..99
- `createRoom(seed, durationMs, now)`, `answer(room, uid, value, now)` with a 150 ms too-fast check, and `standings(room)` using correct, then wrong, then time

Test (`bun test`):

```ts
import { expect, test } from "bun:test";
import { question, createRoom, answer, standings } from "./game";
test("same seed, same question; independent of order", () => {
  expect(question(42, 7)).toEqual(question(42, 7));
  question(42, 0); // making other questions first changes nothing
  expect(question(42, 7)).toEqual(question(42, 7));
});
test("too fast, then correct, then draw rule", () => {
  const r = createRoom(42, 60_000, 0);
  expect(answer(r, "riya", question(42, 0).answer, 100).reason).toBe("TOO_FAST");
  expect(answer(r, "riya", question(42, 0).answer, 2_000).correct).toBe(true);
  expect(answer(r, "kabir", question(42, 0).answer, 3_000).correct).toBe(true);
  expect(standings(r).winnerId).toBeNull(); // 1 correct, 0 wrong each: a draw
});
```

## Known issues

- `Room.status` has only `LIVE` and `ENDED`. A forfeit (one player leaves for good) isn't modelled: a player who disconnects simply stops scoring (topic 14).
- `DEFAULT_OPERATORS` is `["+"]` only. Subtraction, multiplication and division exist in the generator but are not used by any mode yet.
