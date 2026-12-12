# The database schema: tables, keys and indexes

## 1. The problem

Postgres is the permanent record: accounts, saved games, ratings, friendships. Four screens read it constantly:

- Riya's (1000) profile: her rating, wins/losses, last 20 games, head-to-head against Kabir (1030).
- The result page for one game (topic 21).
- The friends page: who's accepted, who's pending.
- The worker saving a game (topic 19).

**Naive design:** one `games` table with `player1_id, player2_id, player1_score, player2_score…`, and the rating as a column on `users`.

- "Riya's last 20 games" becomes `WHERE player1_id = riya OR player2_id = riya ORDER BY ended_at`. An OR across two columns can't use one simple index, so Postgres scans every game. That's fine at 1,000 games, slow at 10 million.
- A 3-player mode needs a schema change.
- One `rating` column means a second game mode would share a rating with the first.
- Without uniqueness rules, a double-click on "add friend" creates two friend requests, and a retried save creates two game rows (topic 19).

The schema has to make the common reads fast and make duplicates *impossible*, not just unlikely.

## 2. The solution in one paragraph

Games and players are split: a `game` row per duel, and a `game_player` row per player per game, with the primary key `(gameId, userId)`. "Riya's games" is a lookup on `game_player.userId`, served by a **composite index** on `(userId, endedAt desc, gameId desc)`: an index sorted by user, then newest first (the game id breaks ties), so any page of games comes straight from the index. To make that possible, `endedAt` is deliberately copied from `game` onto `game_player` (**denormalised**). Ratings live in `user_rating` keyed by `(userId, gameModeId)`, so each mode has its own rating. **Unique constraints** make duplicates impossible: one friendship row per direction, one game per id, one player row per game.

## 3. How it works here

**Files**

- `packages/db/prisma/schema.prisma` (the schema), `packages/db/prisma/migrations/20261207072711_init` (the SQL), `packages/db/prisma/seed.ts` (upserts the game modes)
- `packages/db/index.ts` → `prisma` (one client, `PrismaPg` adapter; IPv4-first DNS fix for Neon, topic 24)
- Repos: `apps/http-backend/src/repos/game.repo.ts`, `follow.repo.ts`, `rating.repo.ts`, `user.repo.ts`
- Writer: `apps/worker/src/persist-game.ts` (topic 19)

**The tables:**

```
user (id uuid PK, username UNIQUE, email UNIQUE, password_hash, created_at)
  │1
  ├──< user_rating (user_id, game_mode_id) PK, rating=1000, games_played
  │        INDEX (game_mode_id, rating DESC)            ← for a leaderboard (not implemented yet)
  ├──< follow (id PK, sender_id, receiver_id, status PENDING|ACCEPTED|REJECTED)
  │        UNIQUE (sender_id, receiver_id), INDEX (receiver_id), INDEX (sender_id)
  ├──< game_player (game_id, user_id) PK, correct, wrong, rating_before, rating_after,
  │        outcome WIN|LOSS|DRAW, ended_at            ← copied from game
  │        INDEX (user_id, ended_at DESC, game_id DESC) ← "my games", one page at a time (topic 26)
  └──< game.winner_id (nullable, ON DELETE SET NULL)
game (id uuid PK = the game id from the matchmaker, game_mode_id, seed, status, started_at,
      ended_at, winner_id)
game_mode (id PK, name UNIQUE SPRINT_DUEL|…, category, players, duration_s)
```

**Key code** (`schema.prisma`, the two most important models):

```prisma
model GamePlayer {
  gameId       String      @map("game_id") @db.Uuid
  userId       String      @map("user_id") @db.Uuid
  correct      Int         @default(0)
  ratingBefore Int         @map("rating_before")   // history shows 1000 → 1017
  ratingAfter  Int         @map("rating_after")
  outcome      GameOutcome                          // WIN / LOSS / DRAW per player
  endedAt      DateTime    @map("ended_at")         // copy of game.endedAt, for the index below
  @@id([gameId, userId])                            // one row per player per game
  @@index([userId, endedAt(sort: Desc), gameId(sort: Desc)]) // "Riya's games", keyset-paged (topic 26)
}

model UserRating {
  userId     String @map("user_id") @db.Uuid
  gameModeId String @map("game_mode_id") @db.Uuid
  rating     Int    @default(1000)
  @@id([userId, gameModeId])                        // one rating per player per mode
  @@index([gameModeId, rating(sort: Desc)])         // top players in a mode
}
```

**How the history query uses the index** (`game.repo.ts` → `findHistoryPage`; the full story is topic 26):

```sql
SELECT … FROM game_player gp … LEFT JOIN LATERAL (the opponent's row, via the PK) opp ON true
WHERE gp.user_id = $1                                    -- index prefix: user_id = riya
  AND (gp.ended_at, gp.game_id) < ($2, $3)               -- after the cursor (later pages only)
ORDER BY gp.ended_at DESC, gp.game_id DESC               -- index order: already sorted
LIMIT 21                                                 -- stop after 20 (+1) index entries
```

## 4. Walkthrough: what Riya's profile reads

1. `GET /profile/riya` → `userRepo.findIdByUsername("riya")`: a lookup on the `username` unique index.
2. Cached details (topic 23), or on a miss: `user` by PK, `countFriends` (follow rows `ACCEPTED` where she is sender *or* receiver: uses both the `sender_id` and `receiver_id` indexes), `user_rating` for her.
3. `countOutcomes`: `GROUP BY outcome WHERE user_id = riya` on `game_player`, which reads every one of her rows (served by the `(user_id, ended_at)` index).
4. `findHistoryPage(riya, none, 21)`: the first page, 20 entries from the index newest first (plus one to know if there's more), with each game's other player through `game_player`'s primary key `(game_id, user_id)`. Older pages come from `GET /profile/riya/games?cursor=…` (topic 26).
5. Head-to-head against Kabir is computed in TypeScript from those recent games.

When the worker saves Riya vs Kabir (g7): one `game` row with the PK `g7`, two `game_player` rows, two `user_rating` upserts on the PK. A second insert of `g7` fails on the PK, which is exactly what makes the save idempotent (topic 19).

## 5. Edge cases and failure modes

- **A double-click on "add friend".** The service checks `findBetween` first. If two requests race past the check, the `@@unique([senderId, receiverId])` makes the second insert fail (see Known issues: the error isn't caught).
- **Two users invite each other at the same moment.** Riya→Kabir and Kabir→Riya are *different* unique keys, so both rows can be created (see Known issues).
- **A user is deleted.** `onDelete: Cascade` removes their ratings, follows and `game_player` rows. `game.winner_id` becomes NULL (`SetNull`), so the opponent's history keeps the game but loses the winner.
- **A duplicate username or email at registration.** The unique index rejects it. `auth.service.ts` → `register` catches the `P2002` error and answers 403 "email already exists" or 409 "username clash, please try again".
- **A game id from the matchmaker** is a UUID (`randomUUID`) and becomes `game.id` directly, so Redis keys, BullMQ job ids and the Postgres row all share one id.

## 6. Trade-offs

- **`game` + `game_player` instead of player1/player2 columns.** Every per-user query is an index lookup, and modes with more players need no schema change. The cost is a join to show an opponent.
- **Denormalised `endedAt`.** The copy lets one index answer "my latest games". It can't drift here because the worker writes both in the same transaction and nothing updates it later.
- **Composite primary keys** (`(gameId, userId)`, `(userId, gameModeId)`) instead of surrogate ids. They prevent duplicates for free and are the natural lookup keys. Slightly more verbose in Prisma (`userId_gameModeId`).
- **Unused enum values.** `GameStatus` has `WAITING`, `IN_PROGRESS` and `ABANDONED`, but only `FINISHED` is ever written, because live games live in Redis (topic 17).
- **The seed stored as text.** The game server's seed is a number, saved with `String(job.seed)`. It's only for replay or audit, and nothing reads it back.

## 7. At 10x or 100x scale

- **`game_player` grows fastest** (2 rows per game). At 100M rows, the `(user_id, ended_at)` index still serves profiles well. `countOutcomes` reads every row of a player, so for heavy players you'd keep a counter table (wins/losses per user and mode) updated in the save transaction.
- **Partitioning.** You'd partition `game` and `game_player` by month, and archive old ones.
- **Leaderboard.** A leaderboard on `(game_mode_id, rating DESC)` is ready, but at scale it would move to a Redis sorted set.
- **Read load.** Profiles and friend lists would move to read replicas.

## 8. Interview questions

1. **Why a separate `game_player` table?** Each player's result is its own row, so "games for user X" is one indexed lookup instead of an OR across two columns. It also supports modes with more than two players.
2. **Why is `endedAt` copied onto `game_player`?** So the composite index `(userId, endedAt desc, gameId desc)` can return a user's latest games already sorted, without joining `game` first. The copy is written in the same transaction, so it can't disagree.
3. **What does the index on `(userId, endedAt desc, gameId desc)` give you?** Postgres jumps to the user's entries (or straight to a cursor inside them) and reads them newest first, stopping after one page. No sort and no scan of other users' games.
4. **How does the schema prevent duplicate saves?** The game id from the matchmaker is the primary key, so a second insert fails. The worker treats that failure as "already saved".
5. **Why is the rating in its own table?** Each game mode gets its own rating, with the key `(userId, gameModeId)`. Adding a mode needs no migration, only a seeded row.
6. **What happens to games when a user deletes their account?** Their own rows cascade away. The game row stays with `winner_id` set to NULL, so the opponent still sees the game in history.
7. **What's one thing a unique constraint can't prevent here?** A pair of reverse friend requests. A→B and B→A are different keys, so you'd need an ordered pair (smaller id first) or a check constraint to make them one.

## 9. Build it yourself

In a scratch Postgres (Docker), create `games(id)`, `game_players(game_id, user_id, ended_at, PK(game_id, user_id))`, insert 200,000 rows for 1,000 users, and compare plans with and without the index.

```ts
test("the composite index turns a scan into an index scan", async () => {
  const before = await plan("SELECT * FROM game_players WHERE user_id=$1 ORDER BY ended_at DESC LIMIT 20");
  expect(before).toMatch(/Seq Scan|Sort/);
  await sql`CREATE INDEX ON game_players (user_id, ended_at DESC)`;
  const after = await plan("SELECT * FROM game_players WHERE user_id=$1 ORDER BY ended_at DESC LIMIT 20");
  expect(after).toMatch(/Index Scan/);
  expect(after).not.toMatch(/Sort/);
  await expect(sql`INSERT INTO game_players VALUES ('g1','u1',now()), ('g1','u1',now())`).rejects.toThrow();
});
```

## Known issues

- Reverse friend requests can both be created: Riya→Kabir and Kabir→Riya sent at the same moment both pass `findBetween` (`friends.service.ts` → `sendRequest`) and don't conflict on `@@unique([senderId, receiverId])`. If both are accepted, the friend count is 2 and the friend appears twice.
- A same-direction double request that races past `findBetween` hits the unique constraint, and the `P2002` error isn't caught in `sendRequest`, so the user gets a 500 instead of "request already exists".
- A rejected request blocks for good: `findBetween` also finds `REJECTED` rows, so neither user can ever send a new request.
- `GameStatus` values `WAITING`, `IN_PROGRESS` and `ABANDONED` are never used, and `Game.status` defaults to `WAITING` though every row is written as `FINISHED`.
- `countOutcomes` reads all of a player's `game_player` rows on every profile view (not cached, `profile.service.ts` → `loadGames`).
