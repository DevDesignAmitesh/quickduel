import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "@repo/db";
import { RedisManager, cacheKeys } from "@repo/redis";
import { cleanupTestData, createUser, type TestUser } from "../helpers/fixtures.ts";
import { startServer, type TestServer } from "../helpers/server.ts";

let api: TestServer;
beforeAll(async () => (api = await startServer()));
afterAll(async () => {
  await cleanupTestData();
  await api.stop();
});

const send = (from: TestUser, sendTo: string) => api.post("/api/v1/friends/requests", { sendTo }, from.token);
const respond = (by: TestUser, sentBy: string, status: string) =>
  api.patch("/api/v1/friends/requests", { sentBy, status }, by.token);

describe("POST /friends/requests", () => {
  let a: TestUser, b: TestUser;
  beforeAll(async () => {
    a = await createUser(api, "fa");
    b = await createUser(api, "fb");
  });

  test("creates a PENDING request and echoes sendTo", async () => {
    const res = await send(a, b.id);
    expect(res).toEqual({
      status: 201,
      body: { success: true, message: "request sent successfully", data: { sendTo: b.id } },
    });
    const row = await prisma.follow.findUniqueOrThrow({
      where: { senderId_receiverId: { senderId: a.id, receiverId: b.id } },
    });
    expect(row.status).toBe("PENDING");
  });

  test("same request again -> 403", async () => {
    expect((await send(a, b.id)).status).toBe(403);
  });

  test("reverse direction while one exists -> 403", async () => {
    expect(await send(b, a.id)).toEqual({ status: 403, body: { success: false, message: "request already exists" } });
  });

  test("to yourself -> 400", async () => {
    expect((await send(a, a.id)).status).toBe(400);
  });

  test("to a user that does not exist -> 404", async () => {
    expect(await send(a, crypto.randomUUID())).toEqual({ status: 404, body: { success: false, message: "user not found" } });
  });

  test("sendTo must be a uuid -> 400", async () => {
    expect((await send(a, "123")).status).toBe(400);
  });

  test("requires auth", async () => {
    expect((await api.post("/api/v1/friends/requests", { sendTo: b.id })).status).toBe(401);
  });
});

describe("PATCH /friends/requests", () => {
  test("receiver accepts; a second answer finds nothing pending", async () => {
    const a = await createUser(api, "ra");
    const b = await createUser(api, "rb");
    await send(a, b.id);

    expect(await respond(b, a.id, "ACCEPTED")).toEqual({
      status: 200,
      body: { success: true, message: "friend request accepted", data: null },
    });
    expect((await respond(b, a.id, "REJECTED")).status).toBe(404);
  });

  test("receiver rejects", async () => {
    const a = await createUser(api, "rc");
    const b = await createUser(api, "rd");
    await send(a, b.id);
    const res = await respond(b, a.id, "REJECTED");
    expect(res.body.message).toBe("friend request rejected");
    const row = await prisma.follow.findFirstOrThrow({ where: { senderId: a.id, receiverId: b.id } });
    expect(row.status).toBe("REJECTED");
  });

  test("a rejected request still blocks a new one (current rule)", async () => {
    const a = await createUser(api, "re");
    const b = await createUser(api, "rf");
    await send(a, b.id);
    await respond(b, a.id, "REJECTED");
    expect((await send(a, b.id)).status).toBe(403);
  });

  test("the sender cannot answer their own request -> 404", async () => {
    const a = await createUser(api, "rg");
    const b = await createUser(api, "rh");
    await send(a, b.id);
    expect((await respond(a, b.id, "ACCEPTED")).status).toBe(404);
  });

  test("status must be ACCEPTED or REJECTED -> 400", async () => {
    const a = await createUser(api, "ri");
    expect((await respond(a, crypto.randomUUID(), "PENDING")).status).toBe(400);
  });
});

describe("GET /friends", () => {
  test("lists friends in both directions and incoming requests only", async () => {
    const me = await createUser(api, "lme");
    const [x, y, z, w] = await Promise.all([
      createUser(api, "lx"),
      createUser(api, "ly"),
      createUser(api, "lz"),
      createUser(api, "lw"),
    ]);
    await send(me, x.id); // I sent, they accepted
    await respond(x, me.id, "ACCEPTED");
    await send(y, me.id); // they sent, I accepted
    await respond(me, y.id, "ACCEPTED");
    await send(z, me.id); // incoming, pending
    await send(me, w.id); // outgoing, pending: not listed

    const res = await api.get("/api/v1/friends", me.token);
    expect(res.status).toBe(200);
    const { friends, incoming } = res.body.data;
    expect(friends.map((f: any) => f.username).sort()).toEqual([x.username, y.username].sort());
    expect(friends[0]).toMatchObject({ id: expect.any(String), username: expect.any(String), since: expect.any(String) });
    expect(incoming).toEqual([{ id: z.id, username: z.username, sentAt: expect.any(String) }]);
    expect(JSON.stringify(res.body)).not.toContain("email");
  });

  test("requires auth", async () => {
    expect((await api.get("/api/v1/friends")).status).toBe(401);
  });
});

describe("GET /friends/search", () => {
  let me: TestUser, other: TestUser;
  beforeAll(async () => {
    me = await createUser(api, "srch");
    other = await createUser(api, "srch");
  });
  const search = (q: string, token = me.token) => api.get(`/api/v1/friends/search?q=${encodeURIComponent(q)}`, token);

  test("finds by username substring, excluding yourself", async () => {
    const res = await search(other.username);
    expect(res.status).toBe(200);
    expect(res.body.data.users).toEqual([{ id: other.id, username: other.username }]);

    const mine = await search(me.username);
    expect(mine.body.data.users.some((u: { id: string }) => u.id === me.id)).toBe(false);
  });

  test("is case-insensitive", async () => {
    const res = await search(other.username.toUpperCase());
    expect(res.body.data.users).toContainEqual({ id: other.id, username: other.username });
  });

  test("never returns emails or password hashes", async () => {
    const res = await search(other.username);
    for (const u of res.body.data.users) expect(Object.keys(u).sort()).toEqual(["id", "username"]);
  });

  test("caches per query, shared across users", async () => {
    const q = `${other.username}`;
    await search(q);
    const ttl = await RedisManager.getInstance().client.ttl(cacheKeys.userSearch(q));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);

    // The other user hits the same cache entry but still never sees themselves.
    const res = await search(q, other.token);
    expect(res.body.data.users.some((u: { id: string }) => u.id === other.id)).toBe(false);
  });

  test("returns at most 20 users", async () => {
    const res = await search("u"); // matches many usernames
    expect(res.body.data.users.length).toBeLessThanOrEqual(20);
  });

  test.each([[""], ["   "], ["x".repeat(33)]])("q=%j -> 400", async (q) => {
    expect((await search(q)).status).toBe(400);
  });

  test("missing q -> 400", async () => {
    expect((await api.get("/api/v1/friends/search", me.token)).status).toBe(400);
  });
});
