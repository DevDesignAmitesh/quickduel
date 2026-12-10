function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env var ${name}`);
  return value;
}

export const env = {
  NODE_ENV: process.env.NODE_ENV ?? "development",
  /** `NODE_ID` (e.g. gs-1), or `GAMESERVER_NODE_ID` from the shared .env. Unique per node. */
  NODE_ID: process.env.NODE_ID || required("GAMESERVER_NODE_ID"),
} as const;
