import { config } from "dotenv";
import { defineConfig, env } from "prisma/config";

// The monorepo keeps a single .env at the repo root.
config({ path: "../../.env" });

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "bun prisma/seed.ts",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
