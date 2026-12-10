/** Pure pairing logic (spec 13 §2.2): no Redis, so it is easy to test. */

export type QueueEntry = { userId: string; rating: number; joinedAt: number };

export const WINDOW = {
  base: 50,
  perSecond: 25,
  max: 400,
  /** after this long, anyone is a fair match */
  anyoneAfterMs: 20_000,
} as const;

/** How far (exclusive) from their rating a user who waited `waitedMs` may be matched. */
export function ratingWindow(waitedMs: number): number {
  if (waitedMs >= WINDOW.anyoneAfterMs) return Infinity;
  return Math.min(WINDOW.max, WINDOW.base + WINDOW.perSecond * (Math.max(0, waitedMs) / 1000));
}

/**
 * Pairs users, oldest first. Each user U takes the untaken user with the closest
 * rating strictly inside U's window (ties: whoever waited longer).
 * `entries` must be ordered by joinedAt, oldest first.
 */
export function findPairs(entries: readonly QueueEntry[], now: number): [QueueEntry, QueueEntry][] {
  const byRating = [...entries].sort((a, b) => a.rating - b.rating || a.joinedAt - b.joinedAt);
  const pos = new Map(byRating.map((e, i) => [e.userId, i]));
  const taken = new Set<string>();
  const pairs: [QueueEntry, QueueEntry][] = [];

  const better = (u: QueueEntry, a: QueueEntry | undefined, b: QueueEntry | undefined) => {
    if (!a) return b;
    if (!b) return a;
    const da = Math.abs(a.rating - u.rating);
    const db = Math.abs(b.rating - u.rating);
    if (da !== db) return da < db ? a : b;
    return a.joinedAt <= b.joinedAt ? a : b;
  };

  for (const u of entries) {
    if (taken.has(u.userId)) continue;
    const window = ratingWindow(now - u.joinedAt);
    const i = pos.get(u.userId)!;

    // Nearest untaken neighbour on each side (in rating order).
    let left: QueueEntry | undefined;
    for (let l = i - 1; l >= 0; l--) {
      const c = byRating[l]!;
      if (u.rating - c.rating >= window) break;
      if (!taken.has(c.userId) && c.userId !== u.userId) {
        left = c;
        break;
      }
    }
    let right: QueueEntry | undefined;
    for (let r = i + 1; r < byRating.length; r++) {
      const c = byRating[r]!;
      if (c.rating - u.rating >= window) break;
      if (!taken.has(c.userId) && c.userId !== u.userId) {
        right = c;
        break;
      }
    }

    const match = better(u, left, right);
    if (!match) continue;
    taken.add(u.userId);
    taken.add(match.userId);
    pairs.push([u, match]);
  }
  return pairs;
}
