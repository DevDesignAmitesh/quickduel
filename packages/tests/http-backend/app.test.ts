import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startServer, type TestServer } from "../helpers/server.ts";

let api: TestServer;
beforeAll(async () => (api = await startServer()));
afterAll(() => api.stop());

describe("app", () => {
  test("GET /health", async () => {
    const res = await api.get("/health");
    expect(res).toEqual({ status: 200, body: { success: true, message: "ok", data: null } });
  });

  test("unknown route -> 404 in the error shape", async () => {
    const res = await api.get("/api/v1/nope");
    expect(res).toEqual({ status: 404, body: { success: false, message: "route not found" } });
  });

  test("malformed JSON -> 400", async () => {
    const res = await api.raw("POST", "/api/v1/auth/login", { rawBody: "{not json" });
    expect(res).toEqual({ status: 400, body: { success: false, message: "invalid JSON body" } });
  });

  test("CORS allows the client origin", async () => {
    const res = await fetch(`${api.base}/health`, { headers: { origin: "http://localhost:3000" } });
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
  });

  test("does not advertise express", async () => {
    const res = await fetch(`${api.base}/health`);
    expect(res.headers.get("x-powered-by")).toBeNull();
  });
});
