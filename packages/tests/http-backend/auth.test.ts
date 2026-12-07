import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import jwt from "jsonwebtoken";
import { prisma } from "@repo/db";
import { cleanupTestData, PASSWORD, TEST_DOMAIN, uniqueEmail } from "../helpers/fixtures.ts";
import { startServer, type TestServer } from "../helpers/server.ts";

let api: TestServer;
beforeAll(async () => (api = await startServer()));
afterAll(async () => {
  await cleanupTestData();
  await api.stop();
});

const register = (email: string, password = PASSWORD) => api.post("/api/v1/auth/register", { email, password });
const login = (email: string, password = PASSWORD) => api.post("/api/v1/auth/login", { email, password });

describe("POST /auth/register", () => {
  test("creates the user with a hashed password and username from the email", async () => {
    const email = uniqueEmail("reg");
    const res = await register(email);
    expect(res).toEqual({ status: 201, body: { success: true, message: "register successful", data: null } });

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.username).toBe(email.split("@")[0]!);
    expect(user.passwordHash).not.toBe(PASSWORD);
    expect(user.passwordHash.startsWith("$2")).toBe(true); // bcrypt
  });

  test("normalizes email case and whitespace", async () => {
    const email = uniqueEmail("case");
    expect((await register(`  ${email.toUpperCase()} `)).status).toBe(201);
    expect(await prisma.user.count({ where: { email } })).toBe(1);
  });

  test("duplicate email -> 403", async () => {
    const email = uniqueEmail("dup");
    await register(email);
    const res = await register(email);
    expect(res).toEqual({ status: 403, body: { success: false, message: "email already exists" } });
  });

  test("taken username gets a random suffix", async () => {
    const local = uniqueEmail("same").split("@")[0]!;
    await register(`${local}@${TEST_DOMAIN}`);
    await register(`${local}@other.${TEST_DOMAIN}`);
    const second = await prisma.user.findUniqueOrThrow({ where: { email: `${local}@other.${TEST_DOMAIN}` } });
    expect(second.username).toMatch(new RegExp(`^${local}_[a-z0-9]{1,6}$`));
  });

  test("odd characters in the email become underscores", async () => {
    const email = `a.b+c${Date.now().toString(36).slice(-4)}@${TEST_DOMAIN}`;
    await register(email);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.username).toMatch(/^a_b_c/);
  });

  test.each([
    [{ email: "not-an-email", password: PASSWORD }, "email"],
    [{ email: "x@y.com", password: "short" }, "password"],
    [{ email: "x@y.com", password: "x".repeat(73) }, "password"],
    [{ password: PASSWORD }, "email"],
    [{}, "email"],
  ])("invalid body %j -> 400 naming %s", async (body, field) => {
    const res = await api.post("/api/v1/auth/register", body);
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message.startsWith(`${field}:`)).toBe(true);
  });
});

describe("POST /auth/login", () => {
  const email = uniqueEmail("login");
  beforeAll(() => register(email));

  test("returns a JWT for the user", async () => {
    const res = await login(email);
    expect(res.status).toBe(200);
    expect(res.body.message).toBe("login successful");
    const payload = jwt.verify(res.body.data.token, process.env.JWT_SECRET!) as jwt.JwtPayload;
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(payload.userId).toBe(user.id);
    expect(payload.exp! - payload.iat!).toBe(7 * 24 * 3600);
  });

  test("wrong password -> 401", async () => {
    expect(await login(email, "wrongpassword")).toEqual({
      status: 401,
      body: { success: false, message: "invalid password" },
    });
  });

  test("unknown email -> 403", async () => {
    expect((await login(uniqueEmail("ghost"))).status).toBe(403);
  });

  test("missing password -> 400", async () => {
    expect((await api.post("/api/v1/auth/login", { email })).status).toBe(400);
  });
});

describe("auth middleware", () => {
  const secret = () => process.env.JWT_SECRET!;
  const cases: [string, () => string | undefined][] = [
    ["no token", () => undefined],
    ["garbage token", () => "not.a.jwt"],
    ["wrong secret", () => jwt.sign({ userId: crypto.randomUUID() }, "other-secret")],
    ["expired", () => jwt.sign({ userId: crypto.randomUUID(), exp: Math.floor(Date.now() / 1000) - 10 }, secret())],
    ["payload without userId", () => jwt.sign({ foo: 1 }, secret())],
  ];

  test.each(cases)("%s -> 401", async (_name, makeToken) => {
    const res = await api.get("/api/v1/profile/whoami", makeToken());
    expect(res).toEqual({ status: 401, body: { success: false, message: "invalid or missing token" } });
  });

  test("non-Bearer scheme -> 401", async () => {
    const token = jwt.sign({ userId: crypto.randomUUID() }, secret());
    const res = await fetch(`${api.base}/api/v1/profile/whoami`, { headers: { authorization: `Token ${token}` } });
    expect(res.status).toBe(401);
  });
});
