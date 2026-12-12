# Reconnect and resume

## 1. The problem

Kabir (1030) is 25 seconds into a duel with Riya (1000). Then one of these happens:
- he presses F5;
- his phone moves from Wi-Fi to 4G and the socket drops for 2 seconds;
- the gateway he's on is restarted by a deploy.

**Naive behaviour:** the socket closes, so the server treats Kabir as gone. Either the game ends (Riya "wins" because Kabir refreshed), or the game continues but Kabir's new socket is a stranger. The server doesn't know which game he's in, he sees the home page, and his score is lost. If his browser *does* remember the game, it might show question 1 again, letting him re-answer easy questions, or show the old question while the server expects a newer one.

Second problem: the countdown. The server says the game ends at `endAt = 1765524000000` (an absolute time in ms). Kabir's laptop clock is 4 seconds fast. His countdown shows 4 seconds less than Riya's, and he panics and stops 4 seconds early.

## 2. The solution in one paragraph

The server never treats a disconnect as leaving the game. The game keeps running on its timer and the player is marked `connected: false`. On every new connection the gateway reads the user's state from Redis (`user:{uid}:state`). If it says `playing:{gid}`, the gateway sends `RESUME` to that game's server, which re-sends everything the client needs: `MATCH_FOUND` (opponent and end time), the player's **current** question, and the scores. The client reconnects automatically with **exponential backoff** (it waits 0.5 s, 1 s, 2 s… up to 10 s between attempts, so a dead server isn't hammered). To fix clock differences, `MATCH_FOUND` carries the server's current time, and the client shifts `endAt` by the difference.

## 3. How it works here

**Files and functions**

- `apps/client/src/lib/realtime/client.ts` → `open` (connect + `onclose` backoff), `case "MATCH_FOUND"` (skew correction, keeps the question if it's the same game), `reconnect`
- `apps/gateway-server/src/server.ts` → `onOpen` (reads state, sends `RESUME` or `MM_SEARCHING`), `onClose` (sends `LEAVE`)
- `apps/game-server/src/game-server.ts` → `resume`, `leave`, `welcome`, `stateFrame`
- `packages/game-core/src/players.ts` → `join` (a rejoin keeps the score), `leave` (only sets `connected = false`)

**Redis keys:** `user:{uid}:state` (`playing:{gid}`), `presence:{uid}`, `room:{gid}` (the snapshot, used by the result page after a full page reload, topic 21).

**Key code: the gateway resumes on connect** (`gateway-server/src/server.ts` → `onOpen`):

```ts
const gid = gameIdFromState(state);                  // "playing:g7" → "g7"
if (gid) {
  user.gid = gid;                                    // so ANSWERs are allowed for g7
  if (!(await publishToGame(gid, { t: "RESUME", d: { uid: userId, gid } })))
    send(ws, frame("ERROR", { code: "NO_GAME_SERVER", gid }));
} else if (state === "searching") {
  send(ws, frame("MM_SEARCHING", {}));               // the search survived too
}
```

**Key code: the game server answers** (`game-server.ts` → `resume`):

```ts
const finished = this.finished.get(gid);
if (finished) return void (await flush(this.redis, [this.gameEndFrame(gid, uid, finished.standings)]));
const joined = this.players.join(gid, uid, Date.now());  // rejoin: connected = true, score kept
if (!joined.ok) {
  if (joined.reason === "GAME_ENDED") return;            // ticker will send GAME_END shortly
  ...
}
await this.write(room, [...this.welcome(room, uid), this.stateFrame(room)]); // MATCH_FOUND + QUESTION + STATE
```

**Key code: clock skew** (`client.ts`):

```ts
case "MATCH_FOUND": {
  const skew = Date.now() - f.d.now;                       // my clock minus the server's
  const same = this.state.match?.gid === f.d.gid ? this.state.match : null;
  this.set({ match: { gid: f.d.gid, endAt: f.d.endAt + skew,  // end time on MY clock
                      question: same?.question ?? null, ... } });
```

**Backoff** (`client.ts` → `onclose`): `delay = Math.min(10_000, 500 * 2 ** attempts++)`. Close code `4000` ("connected from another session", topic 5) means *don't* reconnect: the status becomes `replaced` and the user can choose to play here.

**Timeline of an F5:**

```
Kabir   old socket ─X           new socket ─────────────────────────────►
gw-1    onClose: LEAVE ──┐      onOpen: state=playing:g7 → RESUME ──┐
                         ▼  (per-user chain keeps this order)        ▼
gs-1    leave(): connected=false, STATE→Riya     resume(): connected=true
                                                 → MATCH_FOUND, QUESTION #9, STATE → Kabir
                                                 → STATE (connected) → Riya
```

## 4. Walkthrough: Kabir's Wi-Fi drops for 2 seconds at question 9

1. Kabir has 8 correct and 1 wrong and is on question index 8 (the 9th question). Riya has 9 correct.
2. The socket dies. `gw-1` notices (TCP close, or the ping check after at most 10 s). `onClose` runs `delIfEquals(presence:kabir, gw-1)` (it's ours), reads `playing:g7`, and publishes `LEAVE`.
3. `gs-1` → `leave` → `connected = false` → `STATE` to both. Riya sees "Kabir disconnected". The 60 s timer keeps running.
4. Kabir's client: `onclose` with code 1006 → `reconnecting`, retry in 500 ms (fails, no network), then 1 s (fails), then 2 s (succeeds, on `gw-2` this time).
5. `gw-2` → `onOpen`: `SET presence:kabir gw-2 … GET` returns nil (`gw-1` already deleted it), and the state is `playing:g7` → `RESUME` → `gs-1`.
6. `gs-1` → `resume` → `join` sees Kabir is already in the room → `connected = true`, `qIndex` still 8, score 8/1 untouched. It sends `MATCH_FOUND {endAt, now}` + `QUESTION {index: 8}` + `STATE`.
7. The client recomputes `endAt` with the skew. Since it's the same game id, it keeps the match view, and the question is replaced by the server's question 8 (the same one he left). Riya sees "connected" again. Kabir lost about 3.5 seconds of play, nothing more.

**Full page reload (F5):** same flow, but the browser loses all memory first. The new socket connects, the gateway sends `RESUME`, and the page gets everything back from the frames. The result page can also load a game over HTTP from the snapshot (topic 21).

## 5. Edge cases and failure modes

- **Reconnect after the game ended (within 10 minutes).** The room is still in memory as finished, so `resume` sends `GAME_END` again (`finished.get(gid)`).
- **Reconnect in the gap between `endAt` and the next tick.** `join` returns `GAME_ENDED` and `resume` returns without sending anything. `GAME_END` follows within 250 ms.
- **Reconnect much later.** The worker has cleared `user:{uid}:state` after saving the game (topic 19), so the gateway sends nothing and the user is idle.
- **The owning game server is dead.** The `RESUME` is routed by the ring; once the ring updates, a survivor takes the room over and replies (topic 18).
- **Two tabs.** The newest socket wins; the old one gets code 4000 and doesn't reconnect, so the tabs don't keep fighting.
- **`LEAVE` overtaking `RESUME`.** Prevented by the per-user serial chain in the gateway (topic 6).
- **A stale question in the browser.** The browser keeps its old question until the server's `QUESTION` arrives. An answer to it is ignored as stale if the server's `qIndex` has moved on.

## 6. Trade-offs

- **The server pushes state on connect** (the gateway resumes automatically). The client needs no "resume" logic and no stored game id, so it works after a reload. The cost is a Redis read on every connection.
- **Disconnect doesn't forfeit.** It's kind to flaky connections. A player who really left keeps "playing" (scoring nothing) until the timer ends, and there is no forfeit rule.
- **Skew from one timestamp.** It's simple. It includes the one-way network delay in the "skew" (see Known issues). Proper clock sync (several pings, as NTP does) would be more accurate but isn't needed for a 60 s countdown.
- **Backoff capped at 10 s.** It protects the servers during an outage, but a user who comes back online may wait up to 10 s to reconnect.

## 7. At 10x or 100x scale

- **Reconnect storms.** After a gateway restart, thousands of clients reconnect at once, and each does a Redis read and maybe a `RESUME`. You'd add **jitter** (a random part of the delay) so they don't all retry on the same schedule. The backoff here is exponential but has no jitter.
- **Deploy disconnects.** You'd want graceful gateway drains (stop accepting, let clients move) instead of mass disconnects.

## 8. Interview questions

1. **How does a refreshed page get back into the game?** On every connection the gateway reads the user's state from Redis. If it says `playing:{gid}`, it sends `RESUME`, and the game server re-sends the match details, the current question and the scores.
2. **Why doesn't a disconnect end the game?** Networks drop all the time, especially on mobile. The player is only marked disconnected, the game runs on its timer, and their score is kept so they can come back.
3. **How do you stop a reconnecting player from re-answering old questions?** The server keeps each player's current question index. Resume sends that question, and any answer for an older index is ignored as stale.
4. **How do you handle client clock differences?** `MATCH_FOUND` includes the server's current time. The client computes its offset and shifts the end time onto its own clock, so countdowns match.
5. **Why exponential backoff?** If a server is down, thousands of clients retrying every 500 ms would hammer it as it comes back. Doubling the delay up to 10 s spreads the load.
6. **What happens if two tabs both reconnect?** The newest connection wins, and the old one is closed with code 4000, which tells the client not to reconnect. That stops two tabs kicking each other forever.

## 9. Build it yourself

Build a tiny server holding `{ uid → {qIndex, score, connected} }` and a `state` map `uid → gid`. Write `onDisconnect(uid)` and `onConnect(uid) → frames[]`.

```ts
test("resume returns the current question and keeps the score", () => {
  const s = new Server();
  s.start("g7", ["riya", "kabir"]);
  s.answerCorrect("kabir"); s.answerCorrect("kabir");     // qIndex 2, score 2
  s.onDisconnect("kabir");
  expect(s.player("kabir").connected).toBe(false);
  const frames = s.onConnect("kabir");
  expect(frames.map((f) => f.t)).toEqual(["MATCH_FOUND", "QUESTION", "STATE"]);
  expect(frames[1].d.index).toBe(2);
  expect(s.player("kabir")).toMatchObject({ connected: true, score: 2 });
});
```

## Known issues

- On a normal resume, `join` sets `connected = true` but doesn't reset `qStartedAt` (`players.ts` → `join`). The time spent disconnected counts as time on that question, which inflates `sumAnswerMs`, the tie-breaker. Crash takeover *does* reset it (`game-server.ts` → `restore`).
- The skew correction counts one-way network delay as clock difference (`skew = Date.now() - f.d.now`). The client's countdown ends a few tens of milliseconds late.
- The reconnect backoff has no jitter, so after a gateway restart all its clients retry on the same schedule.
- There's no forfeit. A player who closes the tab for good stays in the game (scoring nothing) until the timer ends.
