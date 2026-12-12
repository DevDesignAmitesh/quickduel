/**
 * Creates N bot users straight in Postgres and writes their JWTs to tokens.json, so 20k bots
 * don't have to log in (bcrypt on every login would load-test the API instead of the game).
 *
 *   bun run seed -- --count 1000            create bot-00001 … bot-01000 (existing ones are kept)
 *   bun run seed -- --delete                remove every bot user and every game a bot played
 *   --i-know                                allow a database that doesn't look local
 */
import { parseArgs } from "node:util";
import { prisma } from "@repo/db";
import jwt from "jsonwebtoken";
import { isLocalDatabaseUrl } from "./safety.ts";

export const BOT_EMAIL_DOMAIN = "@load.test";
export const botName = (i: number) => `bot-${String(i).padStart(5, "0")}`;
export const TOKENS_FILE = new URL("../tokens.json", import.meta.url);

/** A password hash no password matches (not valid bcrypt): bots can't be logged into. */
const NO_LOGIN = "!load-bot";

export type BotToken = { userId: string; username: string; token: string };

async function main() {
  const { values } = parseArgs({
    options: {
      count: { type: "string", default: "100" },
      delete: { type: "boolean", default: false },
      "i-know": { type: "boolean", default: false },
    },
  });

  const url = process.env.DATABASE_URL;
  if (!isLocalDatabaseUrl(url) && !values["i-know"]) {
    const host = (() => {
      try {
        return new URL(url ?? "").hostname;
      } catch {
        return "(unparsable)";
      }
    })();
    console.error(`[seed] DATABASE_URL host "${host}" doesn't look local. Refusing. Pass --i-know if you really mean it.`);
    process.exit(1);
  }

  if (values.delete) {
    const bots = { email: { endsWith: BOT_EMAIL_DOMAIN } };
    // Games first: deleting a user only cascades to its game_player rows, which would leave
    // the game rows behind with no players.
    const games = await prisma.game.deleteMany({ where: { players: { some: { user: bots } } } });
    const { count } = await prisma.user.deleteMany({ where: bots });
    console.log(`[seed] deleted ${count} bot users and ${games.count} of their games`);
    return;
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is not set (it must match the gateway's)");
  const count = Number(values.count);
  if (!Number.isInteger(count) || count < 1 || count > 99_999) throw new Error("--count must be 1..99999");

  for (let start = 1; start <= count; start += 1_000) {
    const end = Math.min(count, start + 999);
    const data = [];
    for (let i = start; i <= end; i++) data.push({ username: botName(i), email: `${botName(i)}${BOT_EMAIL_DOMAIN}`, passwordHash: NO_LOGIN });
    await prisma.user.createMany({ data, skipDuplicates: true });
  }

  const names = Array.from({ length: count }, (_, i) => botName(i + 1));
  const users = await prisma.user.findMany({ where: { username: { in: names } }, select: { id: true, username: true } });
  users.sort((a, b) => a.username.localeCompare(b.username));
  // Same payload the API issues at login: the gateway needs userId + username.
  const tokens: BotToken[] = users.map((u) => ({
    userId: u.id,
    username: u.username,
    token: jwt.sign({ userId: u.id, username: u.username }, secret, { expiresIn: "7d" }),
  }));
  await Bun.write(TOKENS_FILE, JSON.stringify(tokens));
  console.log(`[seed] ${tokens.length} bots ready; tokens in apps/load-bot/tokens.json (valid 7 days)`);
}

if (import.meta.main) {
  main()
    .catch((err) => {
      console.error("[seed]", err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
