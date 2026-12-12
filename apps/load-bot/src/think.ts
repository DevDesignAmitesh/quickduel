/**
 * Think time: how long a bot "takes" to answer. Real reaction times are right-skewed (most
 * answers come fast, a few take much longer), which a log-normal distribution models well.
 *
 * If ln(X) ~ Normal(mu, sigma), then mean(X) = exp(mu + sigma²/2). So for a target mean,
 * mu = ln(mean) - sigma²/2.
 */
export type ThinkOptions = {
  meanMs?: number;
  /** spread of ln(X); 0.5 gives roughly 0.8 s – 4.5 s around a 2 s mean */
  sigma?: number;
  /** floor: stays above the server's 150 ms TOO_FAST check */
  minMs?: number;
  /** cap, so one unlucky draw doesn't stall a bot for half the game */
  maxMs?: number;
  random?: () => number;
};

/** Standard normal from two uniforms (Box–Muller). */
export function standardNormal(random: () => number = Math.random): number {
  const u = 1 - random(); // (0, 1]: log(0) would be -Infinity
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function thinkTimeSampler(opts: ThinkOptions = {}): () => number {
  const mean = opts.meanMs ?? 2_000;
  const sigma = opts.sigma ?? 0.5;
  const min = opts.minMs ?? 200;
  const max = opts.maxMs ?? 15_000;
  const random = opts.random ?? Math.random;
  const mu = Math.log(mean) - (sigma * sigma) / 2;
  return () => Math.min(max, Math.max(min, Math.exp(mu + sigma * standardNormal(random))));
}
