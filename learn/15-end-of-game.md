# End of game: the ticker, and the late-answer bug

## 1. The problem

Arjun (1500) vs Meera (1480), a 60-second duel. At exactly `endAt` the game must stop: no more scoring, the winner decided, both players told, and the result saved exactly once.

**Naive 1: `setTimeout(endGame, 60_000)` per game.**
- 10,000 live duels means 10,000 timers. That's manageable, but each timer lives only in process memory. If the room is rebuilt somewhere else (a restart, a crash takeover), the timer is gone and the game never ends.
- Timers drift under load, and a busy event loop fires them late.

**Naive 2: end the game in the browser.** The client's countdown hits zero and sends "game over". Arjun's client is modified to never send it, or Meera's clock is 4 s fast and ends the game early.

**Naive 3: tell the players, then save.** `GAME_END` goes out, then the save job is queued. Redis hiccups on the queue call. The players saw "You won!", but the game is never saved and the ratings never change.

There's also a subtle one, which was a real bug in this codebase: an answer that arrives a few milliseconds *after* `endAt` can end the room in a way the end-of-game loop never sees.

## 2. The solution in one paragraph

Each game server runs one **ticker**: a loop every 250 ms over its own rooms. A room is finished when the clock has passed its `endAt`, or when it's already marked `ENDED` for any other reason. Finishing runs in the room's serial chain (topic 6) and goes in a fixed order: compute the standings, **queue the save job first**, then send `GAME_END` and write the final snapshot. If queuing fails, nothing was announced, and the next tick tries again. The job id is the game id, so retries never create duplicates. Finished rooms stay in memory for 10 minutes so reconnecting players get `GAME_END` again, then they're deleted.

## 3. How it works here

**Files and functions**

- `apps/game-server/src/game-server.ts`:
  - `scheduleTick` (every `tickMs`, 250 by default)
  - `tick` (finds rooms to finish, drops old finished rooms, refreshes the `playing` state)
  - `finish`, `persistJob`, `gameEndFrame`
- `packages/game-core/src/rooms.ts` → `endExpiredRooms`, `isOver`, `endRoom`, `getStandings`
- `apps/game-server/src/persist.ts` → `createPersistQueue` (BullMQ, `jobId = gid`)

**Redis keys:** `room:{gid}` (the final snapshot, kept for `keepEndedMs`, 10 min); the BullMQ queue `persist-game`.

**Key code** (`game-server.ts` → `tick`):

```ts
async tick(now = Date.now()): Promise<void> {
  this.rooms.endExpiredRooms(now);                 // LIVE and past endAt → ENDED
  for (const room of this.rooms.getAllRooms()) {
    if (!this.meta.has(room.id)) continue;         // not one of ours
    const finished = this.finished.get(room.id);
    if (finished) {                                // already over: delete after 10 min
      if (now >= finished.deleteAt) { this.rooms.deleteRoom(room.id); /* + meta, epoch */ }
      continue;
    }
    // ENDED also covers rooms that a late answer ended (isOver) before this tick saw them.
    if (room.status === "ENDED" || now >= room.endAt) {
      work.push(this.serial(room.id, "finish", () => this.finish(room.id, now)));
      continue;
    }
    // ... every 30 s: refresh the players' playing:{gid} TTL (topic 16)
  }
  await Promise.all(work);
}
```

**Key code** (`game-server.ts` → `finish`, shortened):

```ts
if (this.finished.has(gid)) return;                       // idempotent
if (!(await leaseScripts.fencedFlush(this.redis, { gid, epoch }))) { this.drop(gid); return; } // topic 18
const standings = this.rooms.endRoom(gid)!;               // winner or draw
// Queue first: if Redis hiccups, the next tick retries and nobody saw GAME_END yet.
await this.persist.add(this.persistJob(room, meta, standings, now)); // jobId = gid
this.finished.set(gid, { standings, endedAt: now, deleteAt: now + this.keepEndedMs });
const out = Object.keys(room.players).map((uid) => this.gameEndFrame(gid, uid, standings));
if (await this.write(room, out, Math.ceil(this.keepEndedMs / 1000)))  // GAME_END + ENDED snapshot
  await leaseScripts.release(...);                        // nobody needs to take it over now
```

## 4. Walkthrough: the late-answer bug, then and now

**The bug (before the fix).** The ticker only finished rooms returned by `endExpiredRooms`, which returns rooms that go from `LIVE` to `ENDED` *during that call*.

```
endAt = 60.000 s
59.990  tick: Meera's room is LIVE, not expired yet
60.004  Meera's last ANSWER arrives → submitAnswer → isOver(room, 60.004)
        → flips status to ENDED (side effect), refuses the answer (GAME_ENDED)
60.240  tick: endExpiredRooms() only reports LIVE→ENDED changes; this room is already ENDED
        → not reported → never finished
```

The result: no `GAME_END`, no save job. Both players stared at "0:00" forever, and their `playing:{gid}` state expired after 2 minutes with no result.

**Now.** `tick` doesn't rely on what `endExpiredRooms` returns. It checks every room it owns: `room.status === "ENDED" || now >= room.endAt`. At 60.240 the room is `ENDED` and not in `finished`, so `finish` runs.

**A normal ending:**

1. 60.000 s: `endAt` passes.
2. At the next tick (by 60.250 s), `endExpiredRooms` flips the room to `ENDED` and `tick` queues `finish` on the room's chain, after any answer still being processed.
3. `finish`: fence check passes, standings: Meera 14 correct / 1 wrong, Arjun 13 / 0. Meera wins (more correct comes first).
4. `persist.add({ gid, …, winnerId: meera })` with `jobId = gid`, so it's in BullMQ.
5. `finished.set(...)`, then `GAME_END {outcome: "win"}` to Meera and `{outcome: "loss"}` to Arjun, plus the snapshot with `finished` (TTL 600 s), in one fenced script.
6. The lease is released. The worker saves the game and updates ratings: Meera 1480 → 1497, Arjun 1500 → 1483 (topic 20).
7. 10 minutes later, `tick` deletes the room from memory.

## 5. Edge cases and failure modes

- **Queuing fails** (Redis down). `persist.add` throws, `finished` isn't set and no `GAME_END` is sent. The error is logged by `serial`, and the next tick (250 ms later) tries again.
- **Finishing twice** (two ticks, or a retry after a partial failure). `if (this.finished.has(gid)) return`. Across servers (crash takeover), BullMQ ignores a second job with the same id, and the worker skips a game id that's already saved (topic 19).
- **An answer racing the finish.** `finish` runs on the room's serial chain, so an answer already queued completes first. An answer after `endAt` is refused by game-core (`GAME_ENDED`).
- **A reconnect after the end.** `resume` sees `finished` and re-sends `GAME_END` (topic 14).
- **Server restart or crash.** The ticker isn't tied to a single timer per game: a rebuilt room is picked up by the next tick, and a room past `endAt` is finished at once (topic 18).
- **Tick timing.** `scheduleTick` waits until the previous tick finished before scheduling the next one (`setTimeout` after `await this.tick()`), so ticks never overlap.

## 6. Trade-offs

- **One ticker per server instead of one timer per game.** It survives room rebuilds and has simple cleanup. Games end up to 250 ms late, and each tick scans every room the server holds (cheap for thousands).
- **Queue first, announce second.** The result can't be shown without being saved. If queuing keeps failing, players wait at "0:00" (see Known issues).
- **Keeping ended rooms for 10 minutes** helps reconnects and the result page, at the cost of a little memory per finished game.
- **Server time only.** Fair and cheat-proof. Client countdowns are only a display, corrected for clock skew (topic 14).

## 7. At 10x or 100x scale

- **Scanning every room every 250 ms** is fine for thousands of rooms. At hundreds of thousands per server you'd keep rooms in a min-heap (a priority queue keyed by `endAt`) and only look at the ones due.
- **Save jobs arrive in bursts** when many games start together (for example, after a deploy). BullMQ absorbs them, and the worker count decides how fast ratings update.

## 8. Interview questions

1. **Why a ticker instead of a timer per game?** A timer lives in one process's memory and is lost when a room is rebuilt elsewhere. A ticker that checks every owned room's `endAt` works for new, restored and taken-over rooms alike.
2. **What was the late-answer bug?** An answer just after the end time made game-core mark the room `ENDED` as a side effect. The ticker only finished rooms that changed state during its own call, so that room was never finished. The fix is to finish any room that is `ENDED` or past its end time.
3. **Why queue the save before sending `GAME_END`?** If queuing fails, nobody has been told the result yet, and the next tick retries. The other order could show a result that is never saved.
4. **How do you avoid saving a game twice?** The job id is the game id, so BullMQ drops duplicates. The worker also checks whether the game is already in Postgres inside its transaction.
5. **How late can a game end?** Up to one tick, 250 ms, after `endAt`, plus the time to queue the job. Answers after `endAt` are refused, so the delay doesn't change the result.
6. **Why keep ended rooms in memory?** So a player who reconnects within 10 minutes gets `GAME_END` immediately, and the result page can read the final snapshot before the worker has saved it.

## 9. Build it yourself

Write a `Server` with rooms `{endAt, status, finished}`, a `submit(room, now)` that flips status to `ENDED` when `now >= endAt` (like `isOver`), and a `tick(now)` that "queues" a job into an array. First write the buggy tick (only rooms that changed from `LIVE` during this call), then the fixed one.

```ts
test("a late answer must not leave the room unfinished", () => {
  const s = new Server(); s.create("g1", 60_000);
  s.tick(59_990);
  s.submit("g1", 60_004);          // late answer flips status to ENDED
  s.tick(60_240);
  expect(s.jobs.map((j) => j.gid)).toEqual(["g1"]);
  s.tick(60_490);
  expect(s.jobs).toHaveLength(1);  // not finished twice
});
```

## Known issues

- If `persist.add` keeps failing (for example, Redis is down for minutes), `finish` retries every 250 ms forever and both players see "0:00" with no result. There's no cap, alert or fallback.
- `GAME_END` arrives up to 250 ms after `endAt` (one tick), so the client's countdown sits at zero for a moment.
