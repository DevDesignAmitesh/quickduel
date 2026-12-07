# 06 — game-core implementation

Implements `05-game-core-package.md` as `packages/game-core` (`@repo/game-core`).

## Rules

- In-memory only: no I/O, no Node APIs, no redis/bullmq/db imports → runs on server and client.
- Class singletons via `getInstance()`. Time-based actions take an optional `now` (ms) for testability.
- Tests: `cd packages/game-core && bun test`.

## API

| Class | Actions |
| --- | --- |
| `RoomManager` | `createRoom`, `getRoom`, `getAllRooms(status?)`, `updateRoom`, `deleteRoom`, `getScore`, `getScores`, `getTimer(roomId, userId?)`, `getStandings`, `endRoom`, `endExpiredRooms` |
| `QuestionManager` | `getQuestion(seed, index)`, `getNextQuestion`, `getQuestionsBySeed`, `hasSeed`, `deleteSeed` |
| `PlayerManager` | `join` (or rejoin, score kept), `submitAnswer`, `leave` (marks disconnected) |

Pure helpers: `gameIdToSeed`, `mulberry32`, `generateQuestion`, `checkAnswer`, `toPublicQuestion`.

## Decisions

- **Server-authoritative:** the server checks each answer and sends only the next question, never the answer (`PublicQuestion`). Answers are recomputed from the operands.
- **Seeds:** `gameIdToSeed` uses a pure-JS hash (no `node:crypto`, so it works in browsers). Range 1–`MAX_SEED` (2^31−1) instead of 4 digits, so concurrent games practically never share questions.
- **Questions** are cached per seed in `QuestionManager`, not in `Room`. Deleting a room drops its seed only if no other room uses it.
- **Operators:** all four generate whole, non-negative answers. Default is `+` only (`DEFAULT_OPERATORS`).
- **1v1:** `MAX_PLAYERS = 2` → `ROOM_FULL`.
- **Too fast:** answers under `MIN_ANSWER_MS` (150) after the question → `TOO_FAST`.
- **Clock:** any join/submit after `endAt` ends the room → `GAME_ENDED`. Call `endExpiredRooms()` from a ticker for rooms nobody touches.
- **Winner:** most correct → fewer wrong → otherwise draw (`winnerId: null`).

## Gotchas

- `fastestAnswerMs` starts at `Infinity` and serializes to `null` in JSON (Redis/WebSocket).
- `submitAnswer` / `join` return result unions (`{ ok: false, reason }`), never throw; only `createRoom` throws on a duplicate id.
