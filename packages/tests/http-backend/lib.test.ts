import { describe, expect, test } from "bun:test";
import jwt from "jsonwebtoken";
import { generateToken, verifyToken } from "http-backend/lib/jwt.ts";
import { comparePassword, hashPassword } from "http-backend/lib/password.ts";
import { parse } from "http-backend/lib/validate.ts";
import { HttpError } from "http-backend/lib/http-error.ts";
import { Validator } from "@repo/validators";

describe("jwt", () => {
  test("round-trips the payload", () => {
    const token = generateToken({ userId: "u1" });
    expect(verifyToken(token)).toEqual({ userId: "u1" });
  });

  test("returns null for tampered, foreign or malformed tokens", () => {
    const token = generateToken({ userId: "u1" });
    expect(verifyToken(token.slice(0, -2) + "xx")).toBeNull();
    expect(verifyToken(jwt.sign({ userId: "u1" }, "other"))).toBeNull();
    expect(verifyToken("nope")).toBeNull();
    expect(verifyToken(jwt.sign({ userId: 42 }, process.env.JWT_SECRET!))).toBeNull();
  });
});

describe("password", () => {
  test("hash is salted and verifies", async () => {
    const [h1, h2] = await Promise.all([hashPassword("secret123"), hashPassword("secret123")]);
    expect(h1).not.toBe(h2);
    expect(h1).toMatch(/^\$2[aby]\$10\$/); // bcrypt, cost 10
    expect(await comparePassword("secret123", h1)).toBe(true);
    expect(await comparePassword("secret124", h1)).toBe(false);
  });
});

describe("parse", () => {
  const { schemas } = Validator.getInstance();

  test("returns parsed data", () => {
    expect(parse(schemas.friends.search, { q: "  bob " })).toEqual({ q: "bob" });
  });

  test("throws a 400 HttpError naming the field", () => {
    try {
      parse(schemas.auth.login, { email: "bad", password: "x" });
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(HttpError);
      expect((e as HttpError).status).toBe(400);
      expect((e as HttpError).message.startsWith("email:")).toBe(true);
    }
  });
});
