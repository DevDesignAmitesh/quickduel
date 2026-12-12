/**
 * Load test runner: starts K child processes (≤ 2,500 bots each), ramps the bots up, holds,
 * then prints a JSON summary (and saves it under apps/load-bot/results/).
 *
 *   bun run run -- --bots 1000 --ramp-seconds 60 --hold-seconds 120
 *
 * Options: --bots, --ramp-seconds, --hold-seconds, --gateway-url (default ws://localhost:8080),
 * --accuracy (0..1), --per-process, --admin-url (http backend base) and --admin-token
 * (or ADMIN_TOKEN) to include the server's /admin/metrics in the summary.
 */
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { LatencyHistogram } from "@repo/redis";
import { warnIfRemote } from "./safety.ts";
import { TOKENS_FILE, type BotToken } from "./seed.ts";
import { mergeReports, totalErrors, type StatsReport } from "./stats.ts";

const { values } = parseArgs({
  options: {
    bots: { type: "string", default: "100" },
    "ramp-seconds": { type: "string", default: "30" },
    "hold-seconds": { type: "string", default: "60" },
    "gateway-url": { type: "string", default: "ws://localhost:8080" },
    accuracy: { type: "string", default: "0.9" },
    "per-process": { type: "string", default: "2500" },
    "admin-url": { type: "string" },
    "admin-token": { type: "string" },
  },
});

const bots = Number(values.bots);
const rampS = Number(values["ramp-seconds"]);
const holdS = Number(values["hold-seconds"]);
const accuracy = Number(values.accuracy);
const perProcess = Number(values["per-process"]);
const gatewayUrl = values["gateway-url"]!;
for (const [name, v, ok] of [
  ["--bots", bots, bots >= 1],
  ["--ramp-seconds", rampS, rampS >= 0],
  ["--hold-seconds", holdS, holdS >= 1],
  ["--accuracy", accuracy, accuracy >= 0 && accuracy <= 1],
  ["--per-process", perProcess, perProcess >= 1],
] as const) {
  if (!Number.isFinite(v) || !ok) throw new Error(`${name} is invalid: ${v}`);
}

const tokensPath = fileURLToPath(TOKENS_FILE);
const tokenFile = Bun.file(tokensPath);
if (!(await tokenFile.exists())) throw new Error("no tokens.json: run `bun run seed -- --count N` first");
const available = ((await tokenFile.json()) as BotToken[]).length;
if (available < bots) throw new Error(`tokens.json has ${available} bots; seed at least ${bots}`);

await warnIfRemote(gatewayUrl);

// ---------- children ----------

type Child = { proc: Bun.Subprocess<"pipe", "pipe", "inherit">; latest: StatsReport | null; final: StatsReport | null };
const children: Child[] = [];
const processes = Math.ceil(bots / perProcess);
const childScript = fileURLToPath(new URL("./child.ts", import.meta.url));

async function readLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void) {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of stream) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      onLine(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  }
}

const startedAt = Date.now();
for (let k = 0; k < processes; k++) {
  const from = k * perProcess;
  const to = Math.min(bots, from + perProcess);
  const proc = Bun.spawn(
    ["bun", childScript, "--tokens-file", tokensPath, "--from", String(from), "--to", String(to), "--total", String(bots),
      "--ramp-seconds", String(rampS), "--gateway-url", gatewayUrl, "--accuracy", String(accuracy)],
    { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
  );
  const child: Child = { proc, latest: null, final: null };
  children.push(child);
  void readLines(proc.stdout, (line) => {
    const space = line.indexOf(" ");
    const kind = line.slice(0, space);
    if (kind !== "STATS" && kind !== "FINAL") return;
    const report = JSON.parse(line.slice(space + 1)) as StatsReport;
    child.latest = report;
    if (kind === "FINAL") child.final = report;
  });
}
console.error(`[load-bot] ${bots} bots in ${processes} process(es) -> ${gatewayUrl}; ramp ${rampS}s, hold ${holdS}s`);

// ---------- progress ----------

const pct = (counts: number[]) => new LatencyHistogram(counts).summary();
const duels = (r: StatsReport) => Math.floor(r.gamesFinished / 2);
let lastDuels = 0;
let lastAt = startedAt;

const progress = setInterval(() => {
  const r = mergeReports(children.map((c) => c.latest).filter((x): x is StatsReport => x !== null));
  const now = Date.now();
  const recent = ((duels(r) - lastDuels) / ((now - lastAt) / 60_000)).toFixed(0);
  lastDuels = duels(r);
  lastAt = now;
  const rtt = pct(r.answerRtt);
  const wait = pct(r.matchWait);
  console.error(
    `[load-bot] t=${Math.round((now - startedAt) / 1000)}s connected=${r.connected}/${bots} duels=${duels(r)} (${recent}/min now) ` +
      `errors=${totalErrors(r)} rtt p50/p95/p99=${rtt.p50 ?? "-"}/${rtt.p95 ?? "-"}/${rtt.p99 ?? "-"}ms wait p50/p95=${wait.p50 ?? "-"}/${wait.p95 ?? "-"}ms`,
  );
}, 5_000);

// ---------- stop and summarize ----------

let interrupted = false;
await new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, (rampS + holdS) * 1000);
  process.once("SIGINT", () => {
    interrupted = true;
    clearTimeout(timer);
    resolve();
  });
});
const endedAt = Date.now();
clearInterval(progress);

for (const c of children) {
  c.proc.stdin.write("stop\n");
  await c.proc.stdin.flush();
  c.proc.stdin.end();
}
await Promise.race([Promise.all(children.map((c) => c.proc.exited)), Bun.sleep(15_000)]);
for (const c of children) if (c.proc.exitCode === null) c.proc.kill();

const final = mergeReports(children.map((c) => c.final ?? c.latest).filter((x): x is StatsReport => x !== null));
const minutes = (endedAt - startedAt) / 60_000;

let server: unknown = undefined;
const adminToken = values["admin-token"] ?? process.env.ADMIN_TOKEN;
if (values["admin-url"] && adminToken) {
  const base = values["admin-url"].replace(/\/$/, "");
  const url = base.endsWith("/admin/metrics") ? base : `${base}/api/v1/admin/metrics`;
  try {
    const res = await fetch(url, { headers: { authorization: `Bearer ${adminToken}` } });
    server = res.ok ? ((await res.json()) as { data: unknown }).data : { error: `HTTP ${res.status}` };
  } catch (err) {
    server = { error: err instanceof Error ? err.message : String(err) };
  }
}

const rtt = pct(final.answerRtt);
const wait = pct(final.matchWait);
const summary = {
  config: { bots, rampSeconds: rampS, holdSeconds: holdS, gatewayUrl, accuracy, processes, interrupted },
  startedAt: new Date(startedAt).toISOString(),
  durationS: Math.round((endedAt - startedAt) / 1000),
  connectedPeak: final.connectedPeak,
  connectedAtEnd: final.connected,
  /** two bots per duel: games finished by bots / 2 */
  duelsCompleted: duels(final),
  duelsPerMinute: Math.round((duels(final) / minutes) * 10) / 10,
  answers: { sent: final.answersSent, correct: final.answersCorrect },
  errors: final.errors,
  errorsTotal: totalErrors(final),
  /** client side: ANSWER sent -> ANSWER_RESULT received (bucket upper bounds) */
  answerRttMs: { count: rtt.count, p50: rtt.p50, p95: rtt.p95, p99: rtt.p99 },
  /** client side: MM_SEARCH sent -> MATCH_FOUND received */
  matchWaitMs: { count: wait.count, p50: wait.p50, p95: wait.p95 },
  ...(server === undefined ? {} : { server }),
};

const json = JSON.stringify(summary, null, 2);
console.log(json);
const dir = fileURLToPath(new URL("../results/", import.meta.url));
await mkdir(dir, { recursive: true });
const file = `${dir}run-${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}.json`;
await Bun.write(file, json);
console.error(`[load-bot] summary saved to ${file}`);
process.exit(0);
