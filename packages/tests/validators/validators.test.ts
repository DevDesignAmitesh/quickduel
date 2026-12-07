import { describe, expect, test } from "bun:test";
import { Validator } from "@repo/validators";

const v = Validator.getInstance();
const { schemas } = v;

describe("Validator", () => {
  test("is a singleton", () => {
    expect(Validator.getInstance()).toBe(v);
  });

  test("success returns parsed data", () => {
    expect(v.validate(schemas.auth.register, { email: " A@B.COM ", password: "password123" })).toEqual({
      success: true,
      data: { email: "a@b.com", password: "password123" },
    });
  });

  test("failure names the first bad field", () => {
    const r = v.validate(schemas.auth.register, { email: "a@b.com", password: "short" });
    expect(r).toEqual({ success: false, message: "password: password must be at least 8 characters" });
  });

  test("failure on a non-object uses zod's message as is", () => {
    const r = v.validate(schemas.auth.login, "just a string");
    expect(r.success).toBe(false);
    expect(!r.success && r.message.startsWith("Invalid input")).toBe(true);
  });
});

describe("schemas", () => {
  test("register: password 8..72 chars (bcrypt limit)", () => {
    const ok = (password: string) => schemas.auth.register.safeParse({ email: "a@b.com", password }).success;
    expect(ok("x".repeat(7))).toBe(false);
    expect(ok("x".repeat(8))).toBe(true);
    expect(ok("x".repeat(72))).toBe(true);
    expect(ok("x".repeat(73))).toBe(false);
  });

  test("friend requests need uuids and a final status", () => {
    const id = crypto.randomUUID();
    expect(schemas.friends.sendRequest.safeParse({ sendTo: id }).success).toBe(true);
    expect(schemas.friends.sendRequest.safeParse({ sendTo: "abc" }).success).toBe(false);
    expect(schemas.friends.respondToRequest.safeParse({ sentBy: id, status: "ACCEPTED" }).success).toBe(true);
    expect(schemas.friends.respondToRequest.safeParse({ sentBy: id, status: "PENDING" }).success).toBe(false);
  });

  test("search q is trimmed, 1..32 chars", () => {
    expect(schemas.friends.search.parse({ q: "  hi  " })).toEqual({ q: "hi" });
    expect(schemas.friends.search.safeParse({ q: "   " }).success).toBe(false);
    expect(schemas.friends.search.safeParse({ q: "x".repeat(33) }).success).toBe(false);
  });

  test("username param 1..32 chars", () => {
    expect(schemas.profile.usernameParam.safeParse({ username: "bob" }).success).toBe(true);
    expect(schemas.profile.usernameParam.safeParse({ username: "" }).success).toBe(false);
  });
});
