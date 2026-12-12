import { afterAll, beforeAll, expect, test } from "bun:test";
import type { AddressInfo } from "node:net";
import type { PersistGameJob } from "@repo/validators";
import { GameServer } from "game-server/game-server";
import { createGatewayServer } from "gateway-server/server";
import { Bot } from "load-bot/bot";
import { LoadStats } from "load-bot/stats";
import { Matchmaker } from "matchmaker/matchmaker";
import { cleanupTestData, createUser, type TestUser } from "../helpers/fixtures.ts";
import { startServer, type TestServer } from "../helpers/server.ts";

/**
 * 20 bots against a real local stack (gateway + matchmaker + game server, in this process,
 * on the dev Redis): every bot finishes at least one duel, and nothing errors.
 */
const run = Date.now().toString(36);
const GW = `t-lb-gw-${run}`;
const GS = `t-lb-gs-${run}`;
const BOTS = 20;
const GAME_MS = 3_000;

const router = { lookup: () => GS, size: 1 };
const jobs: PersistGameJob[] = [];
const persist = { add: async (job: PersistGameJob) => void jobs.push(job), close: async () => {} };
const gateway = createGatewayServer(GW, { router, getRating: async () => 1000, onlineIntervalMs: 1_000 });
const gameServer = new GameServer({ nodeId: GS, persist, tickMs: 50, keepEndedMs: 5_000 });
const matchmaker = new Matchmaker({ router, durationMs: GAME_MS });

let api: TestServer;
let url = "";
let matching: ReturnType<typeof setInterval>;
const bots: Bot[] = [];
const stats = new LoadStats();

beforeAll(async () => {
  api = await startServer();
  await gameServer.start();
  await gateway.start();
  await new Promise<void>((resolve) => gateway.server.listen(0, resolve));
  url = `ws://127.0.0.1:${(gateway.server.address() as AddressInfo).port}`;
  matching = setInterval(() => void matchmaker.tick().catch(() => {}), 100);
});

afterAll(async () => {
  clearInterval(matching);
  await Promise.all(bots.map((b) => b.stop()));
  await gateway.close();
  await gameServer.stop();
  await cleanupTestData();
  await api.stop();
});

test(`${BOTS} bots each finish a duel with zero errors`, async () => {
  const users: TestUser[] = [];
  for (let i = 0; i < BOTS; i++) users.push(await createUser(api, `lb${i}`));

  for (const u of users) {
    const bot = new Bot({
      gatewayUrl: url,
      token: u.token,
      stats,
      accuracy: 0.9,
      think: { meanMs: 350, sigma: 0.4, minMs: 200 }, // quicker than a human, but never TOO_FAST
      restMinMs: 200,
      restMaxMs: 400,
    });
    bots.push(bot);
    bot.start();
  }

  const deadline = Date.now() + 25_000;
  while (bots.some((b) => b.duels < 1) && Date.now() < deadline) await Bun.sleep(200);

  expect(bots.map((b) => b.duels).filter((d) => d < 1)).toEqual([]);
  expect(stats.errors).toEqual({});
  expect(stats.connectedPeak).toBe(BOTS);
  expect(stats.answersSent).toBeGreaterThan(BOTS); // several answers per duel
  // every reply was timed against its send (a send without a reply only at the very end)
  expect(stats.answerRtt.count).toBeGreaterThan(0);
  expect(stats.answerRtt.count).toBeLessThanOrEqual(stats.answersSent);
  expect(stats.matchWait.count).toBeGreaterThanOrEqual(BOTS);
  // the server side saw it too: the gateway timed the same answers
  expect(gateway.metrics().answerLatencyMs.count).toBeGreaterThan(0);
  expect(jobs.length).toBeGreaterThanOrEqual(BOTS / 2);
}, 40_000);
