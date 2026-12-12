# Room snapshots in Redis

## 1. The problem

A live duel exists in one game server's memory: the room, both players' question numbers and scores, the end time. Three things need that state *outside* that process:

1. **The result page.** Riya (1000) refreshes the browser on the "you won!" screen. The page loads over HTTP from the API server, which has no access to game-server memory.
2. **Crash recovery.** The game server running Riya vs Kabir (1030) crashes at second 40. Everything in its memory is gone.
3. **Debugging.** "Why did Kabir lose?" You want to look at the room as it was.

**Naive 1: write the room to Postgres on every answer.** About 2 answers per second per game × 10,000 games = 20,000 writes per second to a database about 250 ms away (the production database is in another region, topic 24). Far too slow and expensive for data that's only needed for minutes.

**Naive 2: write a Redis snapshot every few seconds on a timer.** That's cheaper, but the snapshot is always a bit behind. After a crash, the last 2 seconds of answers are lost, and the players already *saw* those answers' results. Now the copy and what players saw disagree.

**Naive 3: write the snapshot after sending the frames, as a separate call.** If the process dies between the two, players saw an update that the copy doesn't have.

## 2. The solution in one paragraph

After **every** change to a room (create, answer, resume, leave, finish), the game server writes the whole room as JSON to `room:{gid}` in Redis, **in the same atomic step** as the frames it sends to players. Players can't see a change that the snapshot doesn't have. The snapshot is small (about 1 KB), expires on its own (game time left + 10 minutes), and carries what anyone needs to rebuild or display the game: the game-core room, player names and ratings, the owner and its epoch, and, once the game is over, the final standings.

## 3. How it works here

**Files and functions**

- `apps/game-server/src/game-server.ts` → `snapshot(room, ttlSeconds?)` (builds the JSON), `write(room, out, ttl?)` (frames + snapshot, fenced), and every handler that calls `write`
- `apps/game-server/src/sender.ts` → `flush(redis, out, snapshot, fence)` (one Lua script for the snapshot and all publishes)
- `packages/redis/src/scripts.ts` → `FENCED_FLUSH` (check the epoch, `SET` the snapshot, `PUBLISH` the frames)
- Readers:
  - `apps/http-backend/src/services/game.service.ts` → `fromSnapshot` (the result page, topic 21)
  - `game-server.ts` → `restore` (crash takeover, topic 18)

**Redis key:** `room:{gid}`, a JSON string. Its TTL is `max(1, seconds left) + 600` while live, then `keepEndedMs` (600 s) after the end. Production Redis runs with AOF on (`--appendonly yes` in `deploy/docker-compose.yml`: every write is appended to a file on disk), so snapshots survive a Redis restart.

**What's inside** (`game-server.ts` → `snapshot`):

```ts
const saved: SavedRoom = {
  ...room,                         // id, seed, endAt, status, players{qIndex, correct, wrong, ...}
  meta: this.meta.get(room.id),    // usernames, ratings at match time, durationMs, startedAt
  owner: this.nodeId,              // which game server wrote it
  epoch: this.epochs.get(room.id) ?? 0,  // ownership generation (topic 18)
  savedAt: Date.now(),
  ...(finished ? { finished: { standings, endedAt } } : {}),  // only after the game ended
};
const ttl = ttlSeconds ?? Math.max(1, Math.ceil((room.endAt - Date.now()) / 1000)) + rtTtl.roomAfterEnd;
return { key: rtKeys.room(room.id), value: JSON.stringify(saved), ttlSeconds: ttl };
```

**Snapshot and frames together** (`FENCED_FLUSH`, simplified):

```lua
if stored_epoch > my_epoch then return 0 end   -- a newer owner exists: write nothing, send nothing
redis.call('SET', roomKey, snapshot, 'EX', ttl) -- the copy
for each (channel, frame): redis.call('PUBLISH', channel, frame)  -- what players see
return 1
```

Before crash takeover existed, this was a Redis **pipeline** (several commands sent together in one round trip): the publishes and then the `SET`. Now it's a Lua script, so a fence check can stop both.

**One answer, end to end:**

```
ANSWER ─► game-core: score++ (memory) ─► write(): MGET presence ─► FENCED_FLUSH:
                                                                    SET room:g7 {...}  ┐ one atomic
                                                                    PUBLISH gw:gw-1 …  │ step in
                                                                    PUBLISH gw:gw-2 …  ┘ Redis
```

## 4. Walkthrough: Riya's 12th correct answer, then a crash, then a refresh

1. Riya answers question 11 correctly. game-core updates memory: `correct 12`, `qIndex 12`.
2. `write` builds the frames (`ANSWER_RESULT`, `QUESTION #12`, `STATE`) and the snapshot `{…players: {riya: {correct: 12, qIndex: 12…}}, owner: "gs-1", epoch: 1}` with a TTL of 25 s left + 600.
3. `FENCED_FLUSH` runs: the epoch is fine, the `SET` and both `PUBLISH`es happen together. Riya sees 12, Kabir sees "Riya 12", and Redis holds 12.
4. `gs-1` crashes. About 5 s later `gs-2` takes over, reads `room:g7`, and rebuilds the room with Riya on question 12 with 12 correct: exactly what she last saw (topic 18).
5. The game ends and the final snapshot has `status: "ENDED"` and `finished: {standings…}` with a 600 s TTL.
6. Riya presses F5 on the result page. The API → `gameService.get` → not in Postgres yet (the worker is a little slow) → `fromSnapshot` reads `room:g7` → status `ENDED`, Riya wins (topic 21).
7. 10 minutes later the key expires. By then the worker has saved the game to Postgres.

## 5. Edge cases and failure modes

- **A crash between the memory update and the write.** The change was never written *or* sent. The new owner rebuilds from the previous snapshot, which matches what players last saw. That one answer is lost, and the player simply answers again.
- **A Redis write fails.** `flush` throws, the handler's error is logged by `serial`, and the frames weren't sent either (same script). Memory has the change, so the next successful write includes it.
- **A zombie server writes an old snapshot.** The fence refuses it (topic 18).
- **Messages without a state change** (error frames such as `TOO_FAST`). These are sent without a snapshot via a plain pipeline. There's nothing to save.
- **The snapshot expires before anyone reads it.** The result page falls back to Postgres. If the worker never saved the game either, the result page returns 404.
- **The snapshot contains the seed.** It never leaves the servers: the result page builds its own response without it (topic 21), and Redis is private (not exposed outside the Docker network).

## 6. Trade-offs

- **The whole room on every change, not a diff.** Simple, and any single snapshot is complete. About 1 KB per answer, roughly 20 MB/s of Redis writes at 10,000 duels: fine for Redis.
- **Redis, not Postgres, for live state.** Fast, in-memory and expiring, but not as durable as a database. AOF gives durability across restarts. The final result goes to Postgres through the worker (topic 19).
- **Snapshot and frames in one atomic step.** Players and the copy can't disagree. It costs one Lua call per change instead of a fire-and-forget pipeline.
- **JSON, not a binary format.** Easy to inspect with `redis-cli GET room:…`, at the cost of a few hundred extra bytes.

## 7. At 10x or 100x scale

- **Write volume.** At 1M duels, that's about 2M snapshot writes per second, past one Redis. You'd shard Redis by game id (Redis Cluster with `{gid}` hash tags, so a room's keys stay together).
- **Smaller snapshots.** You could write deltas or batch several answers per write, accepting a small loss window. You could also keep snapshots only for crash recovery and stream results elsewhere.

## 8. Interview questions

1. **Why snapshot on every change instead of on a timer?** A timer leaves a window where players have seen results the copy doesn't have. After a crash, the rebuilt game would disagree with what they saw.
2. **Why write the snapshot in the same step as the frames?** If they were separate, a crash between them could leave players seeing an update the snapshot lacks. One atomic script means players and the copy always match.
3. **Why Redis and not Postgres?** Live state changes several times a second per game and is only needed for minutes. Redis handles that cheaply in memory with expiry; Postgres gets only the final result.
4. **What's in the snapshot?** The game-core room (seed, end time, each player's question index and totals), usernames and ratings, the owner and its epoch, and the final standings once the game is over. Enough to rebuild the room or render the result.
5. **How long does a snapshot live?** The game's remaining time plus 10 minutes, then 10 minutes after the end. That covers takeover, reconnects and the result page until the worker has saved the game.
6. **What happens to the seed?** It's in the snapshot, because a new owner needs it to regenerate questions. But Redis is private, and the result API never includes it in responses.

## 9. Build it yourself

Write a `GameServer` class that holds rooms in memory and, on each `answer()`, runs one Lua script that `SET`s `room:{id}` and `PUBLISH`es a frame. Then write `rebuild(id)` that loads the snapshot into a fresh instance.

```ts
test("a rebuilt room matches the last frame players saw", async () => {
  const frames: any[] = []; await subscribe("gw:test", (m) => frames.push(JSON.parse(m)));
  const a = new GameServer(); a.create("g7", 42);
  a.answer("g7", "riya", true); a.answer("g7", "riya", true);
  await sleep(50);
  const b = new GameServer(); await b.rebuild("g7");          // "after a crash"
  expect(b.room("g7").players.riya.correct).toBe(frames.at(-1).score); // 2
});
```

## Known issues

- The snapshot stores the game's secret seed in plain text (`...room` in `snapshot()`). Anyone with read access to Redis can compute every answer for live games. That's acceptable only because Redis is private to the server network.
- Every state change rewrites the whole room JSON, even when only one counter changed.
