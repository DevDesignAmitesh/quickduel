/**
 * One load-generating process: runs its share of the bots (up to ~2,500 sockets) and talks to
 * the runner over stdio. stdout: `STATS {json}` every 2 s, `FINAL {json}` at the end.
 * stdin: the line `stop` (or EOF, if the runner died) stops every bot and exits.
 */
import { parseArgs } from "node:util";
import { Bot } from "./bot.ts";
import type { BotToken } from "./seed.ts";
import { LoadStats } from "./stats.ts";

const { values } = parseArgs({
  options: {
    "tokens-file": { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
    total: { type: "string" },
    "ramp-seconds": { type: "string", default: "0" },
    "gateway-url": { type: "string" },
    accuracy: { type: "string", default: "0.9" },
  },
});

const from = Number(values.from);
const to = Number(values.to);
const total = Number(values.total);
const rampMs = Number(values["ramp-seconds"]) * 1000;
const tokens = ((await Bun.file(values["tokens-file"]!).json()) as BotToken[]).slice(from, to);

const stats = new LoadStats();
const bots: Bot[] = [];
const starts: ReturnType<typeof setTimeout>[] = [];

tokens.forEach((t, i) => {
  const bot = new Bot({ gatewayUrl: values["gateway-url"]!, token: t.token, stats, accuracy: Number(values.accuracy) });
  bots.push(bot);
  // Spread every bot (across all processes) evenly over the ramp, by its global index.
  starts.push(setTimeout(() => bot.start(), total > 1 ? ((from + i) / total) * rampMs : 0));
});

const emit = (kind: "STATS" | "FINAL") => process.stdout.write(`${kind} ${JSON.stringify(stats.report())}\n`);
const ticker = setInterval(() => emit("STATS"), 2_000);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  for (const s of starts) clearTimeout(s);
  clearInterval(ticker);
  await Promise.all(bots.map((b) => b.stop()));
  emit("FINAL");
  process.exit(0);
}

for await (const line of console) {
  if (line.trim() === "stop") break;
}
await stop();
