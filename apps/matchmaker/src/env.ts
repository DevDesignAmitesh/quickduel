function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env var ${name}`);
  return value;
}

export const env = {
  NODE_ENV: process.env.NODE_ENV ?? "development",
  /** `NODE_ID` (e.g. mm-1), or `MATCHMAKER_NODE_ID` from the shared .env. Unique per instance. */
  NODE_ID: process.env.NODE_ID || required("MATCHMAKER_NODE_ID"),
  /** SPRINT_DUEL length */
  GAME_DURATION_MS: Number(process.env.GAME_DURATION_MS ?? 60_000),
} as const;
