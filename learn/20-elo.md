# Elo ratings

## 1. The problem

After each duel, both players' ratings should change in a way that feels fair:

- Riya (1000) beats Arjun (1500): a huge upset. She should gain a lot.
- Arjun beats Riya: expected. He should gain very little.
- Riya beats Kabir (1030): close ratings, so roughly half the points.

**Naive approach: +20 for a win, −20 for a loss.** Arjun farms beginners and climbs forever, while Riya's upset counts the same as beating someone at her level. Ratings measure *how much you play*, not *how good you are*.

**Naive 2: compute each player's change separately and round each.** Rounding twice means one player can gain 17 while the other loses 16. Over thousands of games, rating points appear out of nowhere and the average rating drifts upwards.

## 2. The solution in one paragraph

**Elo** turns the rating gap into an **expected score**: the chance one player beats the other, from 0 to 1. After the game, each player moves by `K × (actual − expected)`, where actual is 1 for a win, 0.5 for a draw and 0 for a loss, and **K** (32 here) is the most a single game can move you. An upset (low expected, actual 1) moves a lot; an expected win barely moves. The change is computed **once** for player A, rounded **once**, and B gets exactly the opposite, so the system is **zero-sum**: points only move between players, never appear or vanish.

## 3. How it works here

**Files and functions**

- `apps/worker/src/elo.ts` → `expectedScore`, `eloUpdate`, `K_FACTOR = 32`, `DEFAULT_RATING = 1000`
- `apps/worker/src/persist-game.ts` → `persistGame` (reads current ratings from Postgres, calls `eloUpdate`, writes `game_player.ratingBefore/After` and `user_rating`, topic 19)
- `apps/gateway-server/src/ratings.ts` → `getSprintRating` (the rating used for *matchmaking*, `DEFAULT_RATING` 1000 for new players)
- Tests: `packages/tests/worker/worker.test.ts`

**Tables:** `user_rating (userId, gameModeId) → rating, gamesPlayed`; `game_player.ratingBefore`, `ratingAfter`.

**Key code** (`elo.ts`, all of it):

```ts
export const K_FACTOR = 32;          // max points one game can move
export const DEFAULT_RATING = 1000;  // everyone starts here

/** Chance that `rating` beats `opponent`. 400 points apart ≈ 10:1 odds. */
export function expectedScore(rating: number, opponent: number): number {
  return 1 / (1 + 10 ** ((opponent - rating) / 400));
}

export function eloUpdate(ratingA: number, ratingB: number, outcomeA: EloOutcome, k = K_FACTOR): [number, number] {
  const scoreA = outcomeA === "WIN" ? 1 : outcomeA === "DRAW" ? 0.5 : 0;
  const delta = Math.round(k * (scoreA - expectedScore(ratingA, ratingB))); // rounded ONCE
  return [ratingA + delta, ratingB - delta];                                // zero-sum
}
```

**The numbers for our four players** (measured by running `eloUpdate`):

```
match                      expected(A)  result     A after   B after   move
Riya 1000 vs Arjun 1500    0.0532       Riya wins  1030      1470      ±30  upset
                                        Arjun wins  998      1502      ±2   expected
                                        draw       1014      1486      ±14
Riya 1000 vs Kabir 1030    0.4569       Riya wins  1017      1013      ±17
                                        Kabir wins  985      1045      ±15
Meera 1480 vs Arjun 1500   ~0.47        Meera wins 1497      1483      ±17
equal ratings              0.5          win        +16       −16
```

**The expected-score curve:**

```
expected  1.0 |                         ......------
           0.5 |            .......''''
           0.0 |------''''''
               +----+----+----+----+----+----+----
                 -600 -400 -200   0  200  400  600   (my rating − opponent's)
```

## 4. Walkthrough: Riya beats Arjun

1. The game ends and the worker gets the job: winner Riya (topic 19).
2. Inside the transaction it reads `user_rating` for both, in the SPRINT_DUEL mode: Riya 1000, Arjun 1500.
3. `expectedScore(1000, 1500) = 1 / (1 + 10^(500/400)) = 1 / (1 + 17.78) = 0.0532`. Riya had about a 5% chance.
4. `delta = round(32 × (1 − 0.0532)) = round(30.3) = 30`.
5. Riya → 1030, Arjun → 1470. Total before: 2500. Total after: 2500.
6. Both `game_player` rows store before and after (1000→1030, 1500→1470) so history shows the change. `user_rating` is upserted with `gamesPlayed + 1`.
7. `cache:profile:*` is deleted, so the new 1030 shows on her profile at once (topic 23). The next time she searches, the gateway reads 1030 and the matchmaker pairs her with players near 1030.

## 5. Edge cases and failure modes

- **A new player** has no `user_rating` row. The worker falls back to the rating in the job, then 1000 (`current()` in `persistGame`). The upsert creates the row.
- **A draw** (same correct and wrong, topic 1) gives score 0.5, so the lower-rated player still gains (Riya +14 against Arjun).
- **Huge gaps.** If the expected score is near 1, the favourite gains 0 or 1 and loses up to 32. Rounding can make an expected win worth 0 points.
- **Rounding.** `Math.round` once, then mirrored, so totals are always equal (`packages/tests/worker/worker.test.ts` checks the zero-sum property).
- **Ratings from Postgres, not the job.** If another game finished first, the newer rating is used (topic 19).
- **Concurrent saves for one player** can lose an update (see topic 19's Known issues).

## 6. Trade-offs

- **Elo instead of Glicko-2 or TrueSkill.** Elo is ten lines and easy to explain. It doesn't track *uncertainty*: a brand-new player moves just as slowly as a veteran, so a strong newcomer needs many games to reach their real level. Glicko adds a "rating deviation" that makes new players move faster.
- **K = 32 for everyone.** Fast movement, good for a small player base where people don't play hundreds of games. Chess federations use a higher K for new players and a lower one for established ones.
- **Win/loss only, not margin.** Winning 20–5 counts the same as 11–10. It's simpler and avoids rewarding running up the score, but throws away information.
- **One rating per game mode** (`user_rating` keyed by mode). Ready for more modes, but only SPRINT_DUEL exists.

## 7. At 10x or 100x scale

- **Computation** costs nothing. The real cost is the database write per game (topic 19).
- **Inflation and deflation.** With many players joining and leaving, a pure zero-sum pool drifts (leavers take points with them). Big systems add rating floors, decay or periodic recalibration.
- **A leaderboard** (top N by rating) would use the existing `@@index([gameModeId, rating desc])`. It's not implemented yet.

## 8. Interview questions

1. **What does the expected score mean?** The probability that one player beats the other given their ratings. A 400-point gap means about 10:1 odds, so the stronger player is expected to win about 91% of the time.
2. **Why does an upset move so many points?** The change is K times (actual − expected). If you were expected to score 0.05 and won, you gain about 0.95 × 32 ≈ 30.
3. **What is K?** The most a single game can move a rating. Higher means faster but noisier ratings; here it's 32 for everyone.
4. **How do you keep the system zero-sum?** Compute the change once for one player, round it once, and give the other player exactly the negative. Rounding each side separately would create or destroy points.
5. **What's Elo's main weakness here?** It has no notion of uncertainty, so new players take many games to reach their true rating. Glicko-2 fixes that by tracking confidence and letting uncertain ratings move faster.
6. **Where do the ratings come from when a game is saved?** From Postgres, inside the save transaction, not from the job. That way a game saved later uses ratings updated by games saved earlier.

## 9. Build it yourself

Write `expected(a, b)` and `update(a, b, outcome, k = 32)`. Then run a quick simulation.

```ts
import { expect, test } from "bun:test";
test("Elo: numbers, zero-sum, and convergence", () => {
  expect(update(1000, 1500, "WIN")).toEqual([1030, 1470]);
  expect(update(1000, 1500, "LOSS")).toEqual([998, 1502]);
  expect(update(1000, 1030, "WIN")).toEqual([1017, 1013]);
  for (let i = 0; i < 1000; i++) {
    const a = 800 + Math.random() * 1000, b = 800 + Math.random() * 1000;
    const [x, y] = update(Math.round(a), Math.round(b), "DRAW");
    expect(x + y).toBe(Math.round(a) + Math.round(b));
  }
  // a "true 1400" player who wins 76% against 1200s should climb from 1000 toward ~1400
});
```

## Known issues

- Rating changes are applied as absolute values after a read (`update: { rating }` in `persistGame`). Two games of one player saved at the same moment can lose one change (topic 19).
- There's no rating uncertainty or provisional period: new players move as slowly as experienced ones.
- The leaderboard index exists (`user_rating @@index([gameModeId, rating desc])`), but no leaderboard is implemented yet.
