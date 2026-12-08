// Loaded before every test file (bunfig.toml): use the monorepo's root .env.
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });

// The gateway needs a node id; tests run without one set in .env too.
process.env.GATEWAY_NODE_ID ??= "test-gateway";
