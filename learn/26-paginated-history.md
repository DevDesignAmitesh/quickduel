# Paginated game history: keyset pagination

## 1. The problem

Meera (1480) has played 3,000 duels. Her profile showed her 20 most recent games, and there was no way to see older ones. The obvious way to add pages:

```sql
SELECT … FROM game_player WHERE user_id = 'meera' ORDER BY ended_at DESC LIMIT 20 OFFSET 2000;
```

**Naive approach: OFFSET pagination.** "Page 101 = skip 2,000, take 20."

- **It gets slower with every page.** `OFFSET 2000` makes Postgres read 2,020 index entries and throw 2,000 away. Page 150 reads 3,000 rows to return 20.
- **It shows duplicates when new data arrives.** Meera reads page 1 (games 1–20). Meanwhile she finishes a duel against Arjun (1500), which becomes the new game #1. Everything shifts down by one. Page 2, `OFFSET 20`, now starts with what used to be game #20, which she has already seen. If a game were deleted instead, one would be skipped.
- **It has a tie problem.** If two games ended in the same millisecond, `ORDER BY ended_at` alone doesn't define their order, so they can swap between requests and appear twice or never.

## 2. The solution in one paragraph

**Keyset pagination** (also called cursor pagination) says "give me the 20 games that come *after this one*" instead of "skip N". The order is `ended_at DESC, game_id DESC`: the game id breaks ties, so the order is total (no two rows are ever equal). The response carries a **cursor**, the last item's `(endedAt, gameId)`, base64url-encoded so the client treats it as an opaque string. The next request asks for rows where `(ended_at, game_id) < (cursor)`. With an index on exactly `(user_id, ended_at DESC, game_id DESC)`, Postgres jumps straight to the cursor and reads 21 entries (one extra, to know whether there's another page). Page 150 costs the same as page 1, and new games can't shift anything, because each page is anchored to a row, not a position.

## 3. How it works here

**Files and functions**

- `packages/validators/src/games.ts` → `gameHistoryQuerySchema` (cursor + limit), `encodeHistoryCursor`, `decodeHistoryCursor`
- `apps/http-backend/src/repos/game.repo.ts` → `findHistoryPage` (the SQL)
- `apps/http-backend/src/services/profile.service.ts` → `historyPage` (maps rows, builds `nextCursor`), `getGames`, `loadGames` (the profile's first page)
- `apps/http-backend/src/handlers/profile.handler.ts` → `GET /profile/:username/games`
- `packages/db/prisma/migrations/20261212135801_game_history_keyset_index` (the index)
- `apps/client/src/pages-x/profilepage.tsx` → `loadMore`, the "Load more" button

**Table and index:** `game_player`, index `(user_id, ended_at DESC, game_id DESC)`, which replaced `(user_id, ended_at DESC)`.

**Key code** (`game.repo.ts` → `findHistoryPage`, shortened):

```sql
SELECT gp.game_id, gp.ended_at, gm.name, gp.correct, gp.outcome, gp.rating_before, gp.rating_after,
       opp.username, opp.correct                     -- the opponent's side, via LATERAL … LIMIT 1
FROM game_player gp JOIN game g … JOIN game_mode gm … LEFT JOIN LATERAL (…) opp ON true
WHERE gp.user_id = $1
  AND (gp.ended_at, gp.game_id) < ($2::timestamp(3), $3::uuid)   -- the cursor (row comparison)
ORDER BY gp.ended_at DESC, gp.game_id DESC                       -- same order as the index
LIMIT $4                                                          -- page size + 1
```

The **row comparison** `(a, b) < (x, y)` means `a < x OR (a = x AND b < y)`. Written as one row comparison, Postgres can use it as a single index range condition. Checked with `EXPLAIN`:

```
Limit
  -> Index Only Scan using game_player_user_id_ended_at_game_id_idx
       Index Cond: ((user_id = …) AND (ROW(ended_at, game_id) < ROW(…)))     -- no Sort step
```

**Key code** (`profile.service.ts` → `historyPage`):

```ts
const rows = await gameRepo.findHistoryPage(userId, after, limit + 1);  // one extra row
const page = rows.slice(0, limit);
const last = page.at(-1);
return {
  items: page.map(toItem),                               // { gameId, opponent, myScore, … }
  nextCursor: rows.length > limit && last                // the extra row exists → more pages
    ? encodeHistoryCursor({ endedAt: last.endedAt, gameId: last.gameId })
    : null,
};
```

**Offset versus keyset:**

```
games (newest first):  N  1  2  3 … 19 20 | 21 22 …        N = a game saved after page 1 was read
OFFSET 20 (page 2):              ^^ 20 again, shifted down by N → duplicate
cursor after #20:                          ^^ 21 → "after game #20" doesn't move when N arrives
```

## 4. Walkthrough: Meera scrolls her history while playing

1. She opens her profile. `GET /profile/meera` includes `recentGames` (the first page: 20 items) and `gamesNextCursor = "eyJlIjoi…"`, which encodes `{e: "2026-12-12T13:40:01.204Z", g: "7c1e…"}`, game #20.
2. The page shows 20 games and a "Load more" button.
3. In another tab she plays and beats Arjun. That game is saved as the newest row.
4. She taps "Load more": `GET /profile/meera/games?cursor=eyJlIjoi…`. The validator decodes the cursor; the SQL seeks to `(13:40:01.204, 7c1e…)` in the index and reads the next 21 entries.
5. She gets games #21–#40, exactly the ones after #20. The new game isn't repeated and nothing is skipped (the new game appears at the top the next time she opens the profile).
6. She keeps tapping. On the last page, the extra 21st row doesn't exist, so `nextCursor` is `null` and the button disappears.

## 5. Edge cases and failure modes

- **Several games ending in the same millisecond.** `game_id` orders them, and the cursor carries both values. Tested by paging one game at a time through three tied games (`packages/tests/http-backend/history.test.ts`).
- **A last page that's exactly full.** Fetching `limit + 1` rows means a full page with nothing after it still returns `nextCursor: null`, instead of a cursor that leads to an empty page.
- **A garbage or edited cursor.** It must be base64url of `{e: ISO datetime, g: uuid}`; anything else is a 400 "cursor: invalid cursor" (`games.ts` → `gameHistoryQuerySchema`). A well-formed but made-up cursor is harmless: it's just a position.
- **`limit=51`.** That's a 400, not silently clamped (the choice made in this project), so a client that asks for more than it can get finds out. `limit=0` and `limit=ten` are also 400.
- **Time zones.** `ended_at` is stored as UTC without a zone. The cursor is sent as an ISO string and cast to `timestamp(3)`, so Postgres never applies a session time zone.
- **No games.** `{ items: [], nextCursor: null }`.
- **The profile reloads** (after a friend action). The page drops extra loaded pages and starts again from the fresh first page (`profilepage.tsx` → `useEffect` on `profile`).

## 6. Trade-offs

- **Keyset instead of offset.** Constant cost per page and stable under inserts. The cost: there's no "jump to page 37" and no total page count. You can only go forward (or backward with a second cursor). For an infinite "Load more" list, that's exactly the right shape.
- **An opaque cursor.** The client can't depend on what's inside, so the format can change later (for example, adding a sort option). It isn't signed: a crafted cursor only picks a different starting point, which reveals nothing the user couldn't page to anyway.
- **Raw SQL instead of Prisma's query builder.** Prisma would write the condition as `OR (ended_at < x) OR (ended_at = x AND game_id < y)`, which planners don't always turn into one range scan. The raw row comparison does, and `EXPLAIN` confirms it.
- **The index had to change.** The old `(user_id, ended_at DESC)` couldn't order by `game_id` within ties, so it was replaced (a migration, a slightly bigger index).
- **Computed items** (`myScore`, `opponentScore`, `ratingDelta`) instead of raw rows: the client gets exactly what it displays, and the database layout can change without breaking it.

## 7. At 10x or 100x scale

- **Page cost** is O(log n + page size) forever. The thing that grows is `countOutcomes` on the profile (topic 22), which still counts every row. You'd keep win/loss counters per user instead.
- **Huge histories** might be partitioned by month (topic 22). Keyset pagination works across partitions because it's just a range condition.

## 8. Interview questions

1. **What's wrong with OFFSET for deep pages?** The database must read and discard every skipped row, so page N costs O(N × page size). It also shows duplicates or skips rows when data is inserted or deleted between requests.
2. **How does keyset pagination avoid duplicates?** Each page starts strictly after the last row the client saw, identified by its sort key. New rows before that point don't shift anything.
3. **Why add `game_id` to the order?** `ended_at` alone can tie, and tied rows have no defined order, so they could repeat or vanish across pages. The id makes every row's position unique.
4. **How do you know there's another page without a COUNT?** Ask for `limit + 1` rows. If the extra one comes back, there's more; return `limit` rows and a cursor.
5. **Why make the cursor opaque?** So clients don't build logic on its contents, and the server can change the format or sort keys later without breaking them.
6. **What index does this need and why?** One that matches the filter and the full sort order, `(user_id, ended_at DESC, game_id DESC)`, so the database can seek to the cursor and read the next rows in order without sorting.

## 9. Build it yourself

In SQLite or Postgres, create `games(id, user_id, ended_at)` with 45 rows for one user, three sharing a timestamp. Write `page(after?, limit)` with offset, and again with keyset.

```ts
test("keyset: no duplicates when a row is inserted between pages", () => {
  const p1 = keysetPage(undefined, 20);
  insertGame({ endedAt: Date.now() + 1 });               // newest of all
  const p2 = keysetPage(p1.nextCursor, 20);
  const p3 = keysetPage(p2.nextCursor, 20);
  const ids = [...p1.items, ...p2.items, ...p3.items].map((g) => g.id);
  expect(new Set(ids).size).toBe(45);
  expect(p3.nextCursor).toBeNull();
  // now do the same with offset and watch p2[0] repeat p1[19]
});
```

## Known issues

- Head-to-head on the profile is still computed from the first page only (20 games), not the full history.
- Loading more pages and then reloading the profile (for example, after sending a friend request) collapses the list back to the first page.
- The "Load more" UI was checked with type checks and lint, not in a browser.
