function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env var ${name}`);
  return value;
}

export const env = {
  NODE_ENV: process.env.NODE_ENV ?? "development",
  PORT: Number(process.env.GATEWAY_PORT ?? 8080),
  /** `NODE_ID` (e.g. gw-1), or `GATEWAY_NODE_ID` from the shared .env. Unique per node. */
  NODE_ID: process.env.NODE_ID || required("GATEWAY_NODE_ID"),
  JWT_SECRET: required("JWT_SECRET"),
} as const;
