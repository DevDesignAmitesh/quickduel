# The result page: LIVE, ENDED, FINISHED

## 1. The problem

The duel between Riya (1000) and Kabir (1030) ends. Riya's screen switches to the result page at `/game/{id}/result`. It should show the scores, the winner, and the rating change (1000 → 1017).

But the result travels through several systems at different speeds:

```
t=60.00 s  endAt
t=60.25    game server finishes: GAME_END sent, room snapshot written to Redis
t=60.3–?   worker saves to Postgres and computes the new ratings (usually <1 s, minutes if backed up)
```

**Naive: read only from Postgres.** Riya lands on the page at t=60.3. The worker hasn't saved yet, so Postgres has no row: "Game not found". She refreshes and it appears. A broken first impression, every game.

**Naive 2: read only from the `GAME_END` frame.** It works until she refreshes the page or shares the link. The browser memory is gone, and so is the result.

**Naive 3: show the rating change from the game server.** The game server doesn't compute ratings; the worker does, from Postgres (topic 19). The game server's guess could disagree with what's actually saved.

## 2. The solution in one paragraph

`GET /games/:id` looks in two places and labels the answer with a **status**. If Postgres has the game, it's **FINISHED**: the saved result with real rating changes. If not, it reads the game server's **snapshot** in Redis (topic 17) and reports **LIVE** (still being played) or **ENDED** (over, result known, ratings not saved yet: `ratingAfter: null`). The result page shows what it has and, while the status is ENDED, **polls** every 1.5 s (up to 20 times) until it becomes FINISHED, then shows the rating change. A LIVE game sends the player back to the game screen.

## 3. How it works here

**Files and functions**

- `apps/http-backend/src/handlers/game.handler.ts` → `GET /games/:id` (requires a token: `auth` middleware)
- `apps/http-backend/src/services/game.service.ts` → `gameService.get` (Postgres first), `fromSnapshot` (Redis), `compare` (same ranking as game-core)
- `apps/http-backend/src/repos/game.repo.ts` → `findById`
- `apps/client/src/pages-x/gameresultpage.tsx` → `GameResultPage` (poll on ENDED, redirect on LIVE, `refreshProfile` on FINISHED)
- `apps/client/src/app/game/[id]/result/page.tsx` (route)

**Data:** Postgres `game` + `game_player` + `game_mode`; Redis `room:{gid}`.

**Key code** (`game.service.ts`, shortened):

```ts
async get(id: string): Promise<GameDetails> {
  const game = await gameRepo.findById(id);
  if (game) return { ...fromPostgres(game), status: "FINISHED" };   // saved: real rating changes
  const live = await fromSnapshot(id);                              // not saved (yet)
  if (!live) throw new HttpError(404, "game not found");
  return live;
}

async function fromSnapshot(id: string) {
  let raw; try { raw = await redis.get(rtKeys.room(id)); } catch { return null; } // Redis down → 404
  if (!raw) return null;
  const room = JSON.parse(raw);
  const ranking = Object.values(room.players).sort(compare);        // correct ↓, wrong ↑, time ↑
  const ended = room.status === "ENDED" || Date.now() >= room.endAt;
  const draw = /* top two tie on correct AND wrong (as game-core) */;
  return { status: ended ? "ENDED" : "LIVE", winnerId: ended && !draw ? ranking[0].userId : null,
           players: ranking.map((p) => ({ ..., ratingBefore: meta.players[p.userId].rating,
                                          ratingAfter: null })) };   // never guess the new rating
}
```

**Key code** (`gameresultpage.tsx`):

```ts
const POLL_MS = 1_500, MAX_POLLS = 20;
useEffect(() => {
  if (status !== "ENDED" || polls >= MAX_POLLS) return;          // poll only while unsaved
  const timer = setTimeout(() => { setPolls((n) => n + 1); reload(); }, POLL_MS);
  return () => clearTimeout(timer);
}, [status, polls, reload]);
useEffect(() => { if (status === "LIVE" && isPlayer) router.replace(`/game/${id}`); }, ...);
useEffect(() => { if (finished) void refreshProfile(); }, ...);  // header rating updates
```

**The three states:**

```
         snapshot in Redis            row in Postgres
 LIVE ──(endAt passes)──► ENDED ──(worker saves)──► FINISHED
 redirect to game         scores + winner           scores + winner + 1000→1017
                          ratingAfter: null         poll stops, profile refreshed
                          poll every 1.5 s
```

## 4. Walkthrough: Riya refreshes the result page at the worst moment

1. t=60.25: `GAME_END` arrives and the client navigates to `/game/g7/result`.
2. The page calls `GET /games/g7`. Postgres has no row yet, so `fromSnapshot`: the snapshot says `ENDED`, Riya 9 correct, Kabir 8. → `{status: "ENDED", winnerId: riya, players: [riya 1000→null, kabir 1030→null]}`.
3. The page shows "You won! 9–8" with the rating change as pending, and starts polling.
4. Riya presses F5 at t=60.6. The page reloads, calls the API again: still ENDED from the snapshot. Nothing is lost.
5. t=61.0: the worker commits. Next poll (t≈62.1): Postgres has g7 → `FINISHED`, Riya 1000→1017, Kabir 1030→1013.
6. Polling stops, `refreshProfile()` updates the rating in the header to 1017.
7. A week later, the snapshot is long gone (it lives 10 min), but the link still works from Postgres.

## 5. Edge cases and failure modes

- **The worker is slow for more than 30 s** (20 polls × 1.5 s). Polling stops, and the page shows the ENDED result without the rating change until the user refreshes.
- **Redis is down.** `fromSnapshot` returns `null`, so an unsaved game answers 404 instead of 500.
- **The worker never saves** (permanent failure, topic 19). After 10 minutes the snapshot expires and the link answers 404 forever.
- **Draws.** Ranking uses time as a third tie-break, but a draw is decided only on correct and wrong, the same rule as game-core (`rooms.ts` → `getStandings`), so the snapshot and the saved game agree.
- **A spectator opens a LIVE game.** Only players are redirected to the game screen (`isPlayer`). Others see the live scores without any redirect (and without live updates).
- **Usernames** come from Postgres, with the snapshot's copy as a fallback.
- **The seed** is in the snapshot but never copied into the response (topic 17).

## 6. Trade-offs

- **Two sources with an explicit status**, instead of making the client wait. The page is useful immediately, and the UI can be honest about what's pending. The cost: one endpoint has two code paths that must rank players identically (`compare` duplicates game-core's order).
- **Polling instead of a push** when the worker finishes. Simple and stateless: at most 20 cheap requests per result view. A push (the worker publishing "saved" to the gateway) would be instant but adds a new message type and path.
- **Never guessing `ratingAfter`.** The UI waits a second for the real number rather than showing a guess that could be wrong.

## 7. At 10x or 100x scale

- **Load.** Each finished game creates up to 2 × 20 polls. At 1,000 games per second, that's tens of thousands of requests per second for a few seconds after each game. You'd push a "saved" event over the existing socket, or use longer intervals with backoff.
- **Caching.** FINISHED games never change, so they're perfect for an HTTP cache or CDN (`Cache-Control: immutable`), but the endpoint requires a token, which makes shared caching harder.

## 8. Interview questions

1. **Why can't the result page just read Postgres?** The game is saved asynchronously by a worker, usually a few hundred milliseconds after it ends. Reading only Postgres would show "not found" right when the player arrives.
2. **What do LIVE, ENDED and FINISHED mean?** LIVE is still running (from the Redis snapshot). ENDED means time is up and the result is known, but ratings aren't saved. FINISHED means it's saved in Postgres with real rating changes.
3. **Why is `ratingAfter` null when ENDED?** Ratings are computed by the worker from current Postgres values. The API won't guess a number that might differ from the one saved.
4. **How does the page find out the game was saved?** It polls every 1.5 s while the status is ENDED, up to 20 times. When the status flips to FINISHED it stops and refreshes the user's profile.
5. **What happens if Redis is down?** Saved games still load from Postgres. Unsaved ones answer 404 rather than a 500 error, because a Redis error is treated as "not found".
6. **How do you make sure the snapshot and the saved game show the same winner?** Both use the same ranking: more correct, then fewer wrong. A draw is decided only on correct and wrong in both paths.

## 9. Build it yourself

Write `getResult(id)` that checks a `saved` map first, then a `live` map, returning `{status}`. Then write a client loop that polls while ENDED.

```ts
test("ENDED until saved, then FINISHED; polling stops", async () => {
  live.set("g7", { endAt: Date.now() - 1, players: { riya: 9, kabir: 8 } });
  expect(getResult("g7")).toMatchObject({ status: "ENDED", winner: "riya", ratingAfter: null });
  setTimeout(() => saved.set("g7", { winner: "riya", ratings: { riya: [1000, 1017] } }), 200);
  const seen = await pollUntilFinished("g7", { every: 50, max: 20 });
  expect(seen.at(-1)).toMatchObject({ status: "FINISHED" });
  expect(seen.length).toBeLessThan(20);
});
```

## Known issues

- Any signed-in user can read any game by id (`GET /games/:id` checks only the token, not participation). Game ids are random UUIDs, so this is low risk, but there's no ownership check.
- Polling gives up after 20 tries (~30 s). If the worker is slower, the page never shows the rating change without a manual refresh.
- If saving fails permanently, the result link works for 10 minutes (snapshot) and then answers 404 forever.
- `compare` in `game.service.ts` copies game-core's ranking rule. If one changes without the other, the ENDED and FINISHED views could disagree.
