# Saving finished games: BullMQ, idempotent jobs, one transaction

## 1. The problem

Riya (1000) beats Kabir (1030). Four things must be written to Postgres: the game row, two player rows (scores, outcome, rating before and after), and both players' new ratings. Then both players must be freed to search again.

**Naive 1: the game server writes Postgres directly** when the game ends.
- The database is about 250 ms away and a new connection takes about 1.7 s (topic 24). Each finish holds up the room's serial chain (topic 6) for that long.
- If Postgres is down for a minute, every game ending in that minute either blocks or is lost.

**Naive 2: fire and forget.** Write the game row, then the ratings, as separate queries. The process crashes after the game row: the game shows up in history, but the ratings never changed. Or you retry and now there are two game rows and double rating changes.

**Naive 3: a retry loop around naive 2.** The first attempt actually succeeded but the reply timed out, so the retry saves the game a second time, and Riya gains +17 twice.

Saving must survive outages (be **durable**), happen exactly once in effect (be **idempotent**: running it twice has the same effect as running it once), and be **all or nothing** (be atomic).

## 2. The solution in one paragraph

The game server doesn't touch Postgres. It adds a job to a **BullMQ** queue (a job queue stored in Redis, with retries and backoff) with **`jobId = gameId`**, so adding the same game twice creates one job. Separate **worker** processes take jobs off the queue. Each job runs in **one database transaction** (all its queries commit together or none do). It first checks "is this game already saved?" and stops if so, then reads both players' current ratings from Postgres, computes Elo (topic 20), and writes the game, both player rows and both ratings. Failures are retried 5 times with growing delays. A job that can never succeed (a deleted player, malformed data) fails at once. Either way, the players are freed at the end.

## 3. How it works here

**Files and functions**

- `apps/game-server/src/persist.ts` → `createPersistQueue().add(job)` (`jobId: job.gid`, `attempts: 5`, exponential backoff starting at 1 s, `removeOnComplete: 1000`, `removeOnFail: false`)
- `apps/game-server/src/game-server.ts` → `finish` (adds the job *before* sending `GAME_END`, topic 15), `persistJob` (builds it)
- `apps/worker/src/worker.ts` → `createPersistWorker` (concurrency 8; schema check; the `failed` handler)
- `apps/worker/src/persist-game.ts` → `persistGame` (the transaction), `releasePlayers`, `InvalidGameError`
- `packages/validators/src/realtime.ts` → `persistGameJobSchema`, `PERSIST_GAME_QUEUE = "persist-game"`

**Tables:** `game`, `game_player`, `user_rating` (topic 22). **Redis:** BullMQ's `bull:persist-game:*` keys; `user:{uid}:state`, `cache:profile:{uid}`.

**Key code** (`persist-game.ts` → `persistGame`, shortened):

```ts
return await db.$transaction(async (tx) => {
  if (await tx.game.findUnique({ where: { id: job.gid }, select: { id: true } }))
    return { saved: false, ratings: [] };             // already saved: a retry or duplicate
  if ((await tx.user.count({ where: { id: { in: uids } } })) !== 2)
    throw new InvalidGameError(`game ${job.gid}: a player no longer exists`); // never retry
  const rows = await tx.userRating.findMany({ where: { gameModeId: mode.id, userId: { in: uids } } });
  const current = (p) => rows.find((r) => r.userId === p.uid)?.rating ?? p.ratingBefore ?? DEFAULT_RATING;
  const [afterA, afterB] = eloUpdate(current(a), current(b), outcomeA); // ratings from Postgres
  await tx.game.create({ data: { id: job.gid, status: "FINISHED", seed: String(job.seed),
                                 winnerId: job.winnerId, players: { create: [/* both rows */] } } });
  for (const [uid, rating] of [[a.uid, afterA], [b.uid, afterB]])
    await tx.userRating.upsert({ where: { userId_gameModeId: { userId: uid, gameModeId: mode.id } },
      create: { userId: uid, gameModeId: mode.id, rating, gamesPlayed: 1 },
      update: { rating, gamesPlayed: { increment: 1 } } });
  return { saved: true, ratings: [...] };
});
// catch: unique violation (P2002) = another worker saved it between our check and insert → saved: false
```

**Key code: what's retried and what isn't** (`worker.ts`):

```ts
const parsed = persistGameJobSchema.safeParse(job.data);
if (!parsed.success) throw new UnrecoverableError(...);       // bad shape: fail now, no retries
try { result = await persistGame(data); }
catch (err) {
  if (!(err instanceof InvalidGameError)) throw err;          // DB down etc.: BullMQ retries
  await releasePlayers(data); throw new UnrecoverableError(err.message); // impossible: give up
}
await releasePlayers(data);                                   // free both players, drop profile cache
```

**The pipeline:**

```
game server ──add(job, jobId=gid)──► Redis (BullMQ "persist-game") ──► worker ×N (8 jobs each)
   (fast, local Redis)                 waits safely during DB outages      │
                                                                           ▼  one transaction
                                                   Postgres: game + 2 game_player + 2 user_rating
                                                                           │
                                     Redis: DEL user state (if playing:{gid}), DEL cache:profile:*
```

## 4. Walkthrough: Riya beats Kabir, and Postgres blips

1. At `endAt`, the game server's `finish` → `persist.add({gid: g7, winnerId: riya, players: [riya 9/1, kabir 8/0], …}, {jobId: "g7"})`. The job is in Redis within about 1 ms, and then `GAME_END` goes out.
2. A worker picks up g7. Postgres is unreachable and Prisma throws a connection error. That's not an `InvalidGameError`, so it's rethrown and BullMQ schedules a retry in about 1 s (then 2 s, 4 s, 8 s: exponential).
3. The second attempt: the transaction starts, there's no `game` row with id g7, both users exist, and the ratings read from Postgres are Riya 1000 and Kabir 1030. `eloUpdate(1000, 1030, "WIN")` → `[1017, 1013]`.
4. One commit: `game` (FINISHED, winner riya, seed) + `game_player` ×2 (riya 1000→1017 WIN, kabir 1030→1013 LOSS) + `user_rating` upserts (games played +1).
5. `releasePlayers`: `delIfEquals(user:riya:state, "playing:g7")` and the same for Kabir; `DEL cache:profile:riya, cache:profile:kabir`, so profiles show the new ratings at once (topic 23).
6. Suppose the game server finished g7 twice (for example, after a crash takeover). The second `add` with `jobId g7` is ignored by BullMQ. If it slipped through anyway (say the first job was already removed), the transaction finds the `game` row and returns `saved: false`, writing nothing.

## 5. Edge cases and failure modes

- **Two workers run the same game at once** (a duplicate job). Both pass the `findUnique` check. Only one `game.create` succeeds; the other hits the primary-key unique violation (`P2002`), which is treated as "already saved" (the `catch` in `persistGame`).
- **A player deleted their account mid-game.** `InvalidGameError` → players released → the job fails for good, with no retries.
- **Malformed job data.** It fails the schema → `UnrecoverableError` at once.
- **Postgres down for longer than all retries** (5 attempts: about 1+2+4+8 s). The job ends up failed. The `failed` handler still releases both players, so nobody stays locked, but the game is never saved (see Known issues).
- **A worker crashes mid-job.** The transaction was never committed, so Postgres has nothing. BullMQ notices the job's lock expired (it's "stalled") and gives it to another worker.
- **The worker is down entirely.** Jobs wait in Redis, and players are freed by the 120 s TTL (topic 16). When the worker returns, it catches up.

## 6. Trade-offs

- **A queue between the game and the database.** Game servers never wait on Postgres, and outages are absorbed. The cost: results are *eventually* saved, usually within a second, and there's one more process to run.
- **BullMQ on the existing Redis**, not RabbitMQ or SQS. No new infrastructure, and you get retries, backoff, concurrency and stalled-job recovery. Durability is only as good as Redis's (AOF is on in production).
- **Idempotency in two layers** (the job id, plus "already saved?" inside the transaction, plus the unique-violation catch). The job id alone isn't enough: completed jobs are removed after 1,000, and duplicates can still race.
- **Ratings read from Postgres at save time**, not taken from the job. Postgres is the source of truth. If two games of the same player are saved out of order, ratings follow save order (see Known issues).

## 7. At 10x or 100x scale

- **More workers.** Workers scale horizontally (more processes, or higher `concurrency`), and the limit becomes Postgres write throughput: about 5 rows per game.
- **Batching.** At 100x you'd save many games per transaction and use `UPDATE … SET rating = rating + delta` (a relative update) instead of read-then-write, to cut round trips and avoid lost updates.
- **Failed jobs.** You'd add a dead-letter queue with alerting and a replay tool for failed jobs.

## 8. Interview questions

1. **Why doesn't the game server write to Postgres itself?** The database is slow and far away compared with Redis, and it can be down. A queue lets the game finish instantly and saves the result safely in the background, with retries.
2. **How do you make sure a game is saved exactly once?** The job id is the game id, so the queue drops duplicates. The worker checks for the game row inside its transaction, and if two workers race, the unique key lets only one insert win.
3. **Why one transaction?** The game row, both player rows and both ratings must all exist or none. A crash mid-way rolls everything back, and the retry starts clean.
4. **Which errors are retried and which aren't?** Infrastructure errors (DB down, timeouts) are retried 5 times with exponential backoff. Data that can never succeed (a bad shape, a deleted player) fails immediately as unrecoverable.
5. **Why read ratings from Postgres instead of using the ones in the job?** The job's ratings were captured at match time, and another game might have been saved since. Postgres has the current truth, and the job's values are only a fallback.
6. **What happens to the players if saving fails for good?** The `failed` handler still clears their `playing` state, so they can play again. The game itself is not saved.

## 9. Build it yourself

Use BullMQ with a local Redis and SQLite or Postgres. Write `enqueue(game)` with `jobId: game.id`, and a worker that saves in one transaction and skips existing ids. Make the first attempt throw.

```ts
test("duplicate adds and a failed first attempt still save exactly once", async () => {
  let calls = 0;
  startWorker(async (job) => { if (++calls === 1) throw new Error("db down"); return save(job.data); });
  await enqueue({ id: "g7", winner: "riya" });
  await enqueue({ id: "g7", winner: "riya" });          // ignored: same jobId
  await waitUntil(() => countGames() === 1);
  await save({ id: "g7", winner: "riya" });             // a direct duplicate: skipped
  expect(countGames()).toBe(1);
  expect(calls).toBe(2);
});
```

## Known issues

- Possible lost rating update: the worker runs 8 jobs at once (`concurrency: 8`), reads ratings, then writes absolute values (`update: { rating }`) under Postgres's default isolation level (Read Committed). If one player has two unsaved games processed at the same time, possible when the worker is backed up and the 120 s TTL already freed them to play again, both jobs read the same starting rating and the second write overwrites the first change.
- After 5 failed attempts the game is never saved. Failed jobs are kept (`removeOnFail: false`), but there's no alert or replay tool, and the players are released as if the game never happened.
- `removeOnComplete: 1000` means BullMQ only remembers the last 1,000 completed job ids. Older duplicates are caught by the worker's "already saved?" check, not by the queue.
