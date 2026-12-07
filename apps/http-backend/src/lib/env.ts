function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env var ${name}`);
  return value;
}

export const env = {
  NODE_ENV: process.env.NODE_ENV ?? "development",
  PORT: Number(process.env.HTTP_PORT ?? 4000),
  JWT_SECRET: required("JWT_SECRET"),
  JWT_EXPIRES_IN: "7d",
  CORS_ORIGINS: (process.env.CORS_ORIGINS ?? "http://localhost:3000").split(","),
} as const;
