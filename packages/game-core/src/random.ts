/**
 * Deterministic helpers with no Node APIs, so they run the same on the server
 * and in the browser.
 */

/** 32-bit string hash (cyrb53-style mixing). Same string -> same number. */
export function hashString(str: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h1 ^ h2) >>> 0;
}

/** Largest seed: mulberry32 works on 32-bit ints. */
export const MAX_SEED = 0x7fffffff;

/**
 * Same game id -> same seed in [min, max]. The default range is ~2.1 billion
 * seeds, so concurrent games practically never share a question set.
 */
export function gameIdToSeed(gameId: string, min = 1, max = MAX_SEED): number {
  return min + (hashString(gameId) % (max - min + 1));
}

/** Seedable PRNG: same seed -> same sequence of numbers in [0, 1). */
export function mulberry32(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer in [min, max]. */
export const randInt = (rand: () => number, min: number, max: number) =>
  min + Math.floor(rand() * (max - min + 1));
