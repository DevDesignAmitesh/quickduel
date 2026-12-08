import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { connect as tcpConnect, type AddressInfo } from "node:net";
import { gatewayKeys, RedisManager } from "@repo/redis";
import { NodeRegistry } from "gateway-server/registry";
import { createGatewayServer } from "gateway-server/server";
import jwt from "jsonwebtoken";
import { WebSocket } from "ws";
import { createUser, type TestUser } from "../helpers/fixtures.ts";
import { startServer, type TestServer } from "../helpers/server.ts";

const NODE_ID = `test-gw-${Date.now().toString(36)}`;
const gateway = createGatewayServer(NODE_ID);
let api: TestServer;
let alice: TestUser;
let url: string;

beforeAll(async () => {
  api = await startServer();
  alice = await createUser(api, "gw");
  await new Promise<void>((resolve) => gateway.server.listen(0, resolve));
  url = `ws://127.0.0.1:${(gateway.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await gateway.close();
  await api.stop();
});

/** Opens an authenticated socket and resolves with it and its first message. */
function connect(query: string): Promise<{ ws: WebSocket; first: any }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${url}/${query}`);
    ws.once("message", (data) => resolve({ ws, first: JSON.parse(String(data)) }));
    ws.once("error", reject);
  });
}

/**
 * Sends a raw upgrade request and returns the HTTP status the server answers with.
 * (Bun's ws client doesn't expose the status of a refused handshake.)
 */
function upgradeStatus(query: string): Promise<number> {
  const { port } = gateway.server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const socket = tcpConnect(port, "127.0.0.1", () => {
      socket.write(
        [
          `GET /${encodeURI(query)} HTTP/1.1`,
          "Host: 127.0.0.1",
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Version: 13",
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
          "",
          "",
        ].join("\r\n"),
      );
    });
    socket.once("data", (chunk) => {
      socket.destroy();
      resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(String(chunk))?.[1]));
    });
    socket.once("error", reject);
  });
}

const waitFor = async (check: () => boolean) => {
  for (let i = 0; i < 50 && !check(); i++) await Bun.sleep(20);
};

describe("gateway server", () => {
  test("a valid token passes the handshake (101)", async () => {
    expect(await upgradeStatus(`?token=bearer ${alice.token}`)).toBe(101);
    await waitFor(() => gateway.users.size === 0);
  });

  test("accepts a valid bearer token and stores the user", async () => {
    const { ws, first } = await connect(`?token=bearer ${alice.token}`);
    expect(first).toEqual({ type: "connected", data: { username: alice.username, nodeId: NODE_ID } });

    const stored = gateway.users.get(alice.id);
    expect(stored).toMatchObject({ username: alice.username, GATEWAY_NODE_ID: NODE_ID });
    expect(stored?.ws).toBeDefined();

    ws.close();
    await waitFor(() => !gateway.users.get(alice.id));
    expect(gateway.users.get(alice.id)).toBeUndefined();
  });

  test("rejects missing, malformed and invalid tokens with 401", async () => {
    expect(await upgradeStatus("")).toBe(401);
    expect(await upgradeStatus(`?token=${alice.token}`)).toBe(401);
    expect(await upgradeStatus("?token=bearer not-a-jwt")).toBe(401);
    const forged = jwt.sign({ userId: alice.id }, "wrong-secret");
    expect(await upgradeStatus(`?token=bearer ${forged}`)).toBe(401);
    expect(gateway.users.size).toBe(0);
  });

  test("rejects a valid token for a user that does not exist", async () => {
    const ghost = jwt.sign({ userId: crypto.randomUUID() }, process.env.JWT_SECRET!);
    expect(await upgradeStatus(`?token=bearer ${ghost}`)).toBe(401);
  });

  test("a new connection replaces the user's old one", async () => {
    const a = await connect(`?token=bearer ${alice.token}`);
    const closed = new Promise<number>((resolve) => a.ws.once("close", (code) => resolve(code)));
    const b = await connect(`?token=bearer ${alice.token}`);
    expect(await closed).toBe(4000);
    expect(gateway.users.size).toBe(1);
    b.ws.close();
    await waitFor(() => gateway.users.size === 0);
  });

  test("/health reports the node", async () => {
    const port = (gateway.server.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(await res.json()).toMatchObject({ status: "ok", nodeId: NODE_ID });
  });
});

describe("NodeRegistry", () => {
  const redis = RedisManager.getInstance().client;

  test("registers with a TTL and deregisters", async () => {
    const registry = new NodeRegistry(NODE_ID, 1234, () => 7);
    await registry.register();
    try {
      const record = JSON.parse((await redis.get(gatewayKeys.node(NODE_ID)))!);
      expect(record).toMatchObject({ nodeId: NODE_ID, port: 1234, connections: 7 });
      expect(await redis.ttl(gatewayKeys.node(NODE_ID))).toBeGreaterThan(0);
      expect(await redis.sismember(gatewayKeys.nodes(), NODE_ID)).toBe(1);
    } finally {
      await registry.deregister();
    }
    expect(await redis.exists(gatewayKeys.node(NODE_ID))).toBe(0);
    expect(await redis.sismember(gatewayKeys.nodes(), NODE_ID)).toBe(0);
  });
});
