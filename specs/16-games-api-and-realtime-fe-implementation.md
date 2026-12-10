# 16 — `GET /games/:id` + frontend on the real-time servers

## Run (everything)

```bash
bun run db:up
bun run http:dev & bun run gameserver:dev & bun run matchmaker:dev & bun run gateway:dev & bun run worker:dev
cd apps/client && bun run dev
```

Client env: `NEXT_PUBLIC_API_URL` (default `http://localhost:4000/api/v1`), `NEXT_PUBLIC_WS_URL` (default `ws://localhost:8080`).

## `GET /api/v1/games/:id` (auth)

```
controllers/game.controller.ts  validates :id (uuid, `schemas.games.idParam`)
services/game.service.ts        Postgres first, then the game server's `room:{gid}` snapshot
repos/game.repo.ts              findById
```

`{ game: { id, mode, category, durationS, status, startedAt, endedAt, endAt, winnerId, players[] } }`, players best first, each `{ id, username, correct, wrong, ratingBefore, ratingAfter, outcome }`.

| status | source | ratingAfter / outcome |
| --- | --- | --- |
| `FINISHED` | Postgres (saved by the worker) | set |
| `ENDED` | snapshot, time is up, worker not done yet | `null` / computed (game-core rule: correct, then wrong, then time; tie on correct+wrong = draw) |
| `LIVE` | snapshot | `null` / `null` |

404 when neither has it (snapshots live 10 min after the end). Never returns the seed. Redis down → snapshot lookup is skipped (404), not a 500. Any signed-in user can read any game (profiles link to opponents' games).

## Frontend

```
lib/realtime/client.ts          RealtimeClient: one socket, external store (subscribe/getSnapshot), reconnect with backoff
providers/realtime-provider.tsx connects while signed in; useRealtime() -> { state, client }
app/game/layout.tsx             AuthGate for /game/*
pages-x/onlinesearchpage.tsx    MM_SEARCH when the socket is open, MM_CANCEL on leave/cancel, -> /game/:gid on MATCH_FOUND
pages-x/livegamepage.tsx        live duel from socket state; falls back to GET /games/:id (reload, old link, not a player)
pages-x/gamepage.tsx            now interactive: Enter / button submits, cleared after each result, "Wrong — try again"
pages-x/gameresultpage.tsx      GET /games/:id, polls while ENDED until FINISHED, then refreshes the header rating
components/resultcard.tsx       title from outcome (VICTORY / DEFEAT / DRAW), rating change, Play again
pages-x/homepage.tsx            "N online now" from the gateway
```

- Game cards link to `/game/new/search?mode=…`; only `SPRINT_DUEL` is live, other modes show "coming soon".
- Countdown corrects for clock skew: `MATCH_FOUND` now carries the server's `now`.
- A reload mid-game works: the gateway sends RESUME on connect, MATCH_FOUND + the same question come back.
- "Open somewhere else" (close code 4000) offers "Play here" instead of reconnecting in a loop.
- Tokens issued before usernames were added to the JWT are refused by the gateway; the client detects that and logs the user out so they sign in again.

## Verified

- 150 tests (4 new for the endpoint), client `tsc`, `eslint`, `next build`.
- In Chrome against a scripted opponent, with all six processes running: home shows "2 online now" → Sprint Duel → matched → wrong answer shows the hint, right answer gives the next question and the score → time up → result page DEFEAT 1–9 with 1000 → 984 (−16) / 1000 → 1016 (+16) → header rating 984. No console errors.

## Still mock / not done

- Live players list and friends list on the dashboard (no list APIs yet; the online *count* is real).
- Watching other players' live games (shows "game in progress").
- Crash takeover (Dec 13).
