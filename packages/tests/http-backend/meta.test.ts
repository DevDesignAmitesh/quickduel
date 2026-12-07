import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cleanupTestData } from "../helpers/fixtures.ts";
import { startServer, type TestServer } from "../helpers/server.ts";

let api: TestServer;
beforeAll(async () => (api = await startServer()));
afterAll(async () => {
  await cleanupTestData();
  await api.stop();
});

describe("GET /game-modes", () => {
  test("public, in dashboard order, with mode details", async () => {
    const res = await api.get("/api/v1/game-modes");
    expect(res.status).toBe(200);
    const modes = res.body.data.gameModes;
    expect(modes.map((m: any) => m.name)).toEqual(["SPRINT_DUEL", "FASTEST_FINGERS_DUELS", "MIND_SNAP_DUELS"]);
    expect(modes[0]).toEqual({ id: expect.any(String), name: "SPRINT_DUEL", category: "MATHS", players: 2, durationS: 60 });
  });
});
