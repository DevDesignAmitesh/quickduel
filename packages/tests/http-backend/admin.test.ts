import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { LatencyHistogram, metricsKeys, RedisManager } from "@repo/redis";
import { startServer, type TestServer } from "../helpers/server.ts";

const redis = RedisManager.getInstance().client;
const run = Date.now().toString(36);
const TOKEN = `admin-${run}`;
const GW_A = `t-adm-gwa-${run}`;
const GW_B = `t-adm-gwb-${run}`;
const GS = `t-adm-gs-${run}`;
const DEAD = `t-adm-dead-${run}`;
const ids = [GW_A, GW_B, GS, DEAD];

let api: TestServer;
const previous = process.env.ADMIN_TOKEN;

/** What a service's MetricsReporter would have written. */
async function snapshot(nodeId: string, service: string, extra: Record<string, unknown>) {
  const body = { nodeId, service, at: Date.now(), process: { cpuPercent: 1, rssMb: 50, eventLoopLagMs: 0, uptimeS: 1 }, ...extra };
  await redis.set(metricsKeys.node(nodeId), JSON.stringify(body), "EX", 15);
  await redis.sadd(metricsKeys.nodes(), nodeId);
}

beforeAll(async () => {
  process.env.ADMIN_TOKEN = TOKEN;
  api = await startServer();
  await snapshot(GW_A, "gateway", { sockets: 10, answerLatencyHist: LatencyHistogram.from(Array(99).fill(8)).counts });
  await snapshot(GW_B, "gateway", { sockets: 5, answerLatencyHist: LatencyHistogram.from([400]).counts });
  await snapshot(GS, "game-server", { activeDuels: 7, answersPerSec: 2 });
  await redis.sadd(metricsKeys.nodes(), DEAD); // crashed: listed, snapshot expired
});

afterAll(async () => {
  if (previous === undefined) delete process.env.ADMIN_TOKEN;
  else process.env.ADMIN_TOKEN = previous;
  await redis.del(...ids.map(metricsKeys.node));
  await redis.srem(metricsKeys.nodes(), ...ids);
  await api.stop();
});

describe("GET /admin/metrics", () => {
  test("401 without a token or with a wrong one", async () => {
    expect((await api.get("/api/v1/admin/metrics")).status).toBe(401);
    expect((await api.get("/api/v1/admin/metrics", `${TOKEN}x`)).status).toBe(401);
  });

  test("a user's JWT is not an admin token", async () => {
    expect((await api.get("/api/v1/admin/metrics", "eyJhbGciOiJIUzI1NiJ9.e30.x")).status).toBe(401);
  });

  test("404 when ADMIN_TOKEN isn't configured", async () => {
    delete process.env.ADMIN_TOKEN;
    try {
      expect((await api.get("/api/v1/admin/metrics", TOKEN)).status).toBe(404);
    } finally {
      process.env.ADMIN_TOKEN = TOKEN;
    }
  });

  test("with the token: live nodes and totals; dead nodes pruned", async () => {
    const res = await api.get("/api/v1/admin/metrics", TOKEN);
    expect(res.status).toBe(200);
    const data = res.body.data;
    const mine = data.nodes.filter((n: any) => ids.includes(n.nodeId));
    expect(mine.map((n: any) => n.nodeId).sort()).toEqual([GS, GW_A, GW_B].sort());
    expect(await redis.sismember(metricsKeys.nodes(), DEAD)).toBe(0);

    // other nodes (a dev stack on the same redis) may add to the totals
    expect(data.totals.activeDuels).toBeGreaterThanOrEqual(7);
    expect(data.totals.sockets).toBeGreaterThanOrEqual(15);
    // 99 fast answers on A + 1 slow on B: merged p99 is the fast bucket, max is not reported as p99
    expect(data.totals.answerLatencyMs.count).toBeGreaterThanOrEqual(100);
    expect(data.totals.answerLatencyMs.p50).toBe(10);
  });
});
