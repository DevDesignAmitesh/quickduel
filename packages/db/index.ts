import dns from "node:dns";
import net from "node:net";
import { PrismaPg } from "@prisma/adapter-pg";

// Neon's hostname resolves to 3 IPv4 + 3 IPv6 addresses. By default the runtime races them
// ("happy eyeballs") and abandons each attempt after 250 ms: inside Docker (no IPv6 route),
// on a VM ~250 ms from the database, that dropped 15-40% of new connections ("Connection
// terminated unexpectedly" / ETIMEDOUT). Try IPv4 first, one address at a time.
dns.setDefaultResultOrder("ipv4first");
net.setDefaultAutoSelectFamily(false);
import { PrismaClient } from "./generated/prisma/client.js";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function createClient() {
  const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL! });
  return new PrismaClient({ adapter });
}

// Reuse one client across hot reloads in development.
export const prisma = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

export * from "./generated/prisma/client.js";
