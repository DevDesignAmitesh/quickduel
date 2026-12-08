import { describe, expect, test } from "bun:test";
import { tokenFromUrl } from "gateway-server/lib/jwt.ts";
import { UserManager } from "gateway-server/users";
import type { WebSocket } from "ws";

describe("tokenFromUrl", () => {
  test("reads `?token=bearer <jwt>` with any casing and space encoding", () => {
    expect(tokenFromUrl("/?token=bearer abc.def")).toBe("abc.def");
    expect(tokenFromUrl("/?token=Bearer%20abc.def")).toBe("abc.def");
    expect(tokenFromUrl("/?token=BEARER+abc.def")).toBe("abc.def");
  });

  test("rejects a missing token, prefix or value", () => {
    expect(tokenFromUrl(undefined)).toBeNull();
    expect(tokenFromUrl("/")).toBeNull();
    expect(tokenFromUrl("/?token=")).toBeNull();
    expect(tokenFromUrl("/?token=abc.def")).toBeNull();
    expect(tokenFromUrl("/?token=bearer")).toBeNull();
    expect(tokenFromUrl("/?token=bearer a b")).toBeNull();
  });
});

describe("UserManager", () => {
  const fakeWs = () => {
    const closed: number[] = [];
    return { ws: { close: (code: number) => closed.push(code) } as unknown as WebSocket, closed };
  };

  test("adds, gets and removes users", () => {
    const users = new UserManager();
    const { ws } = fakeWs();
    users.add({ userId: "u1", username: "alice", ws, GATEWAY_NODE_ID: "n1" });
    expect(users.size).toBe(1);
    expect(users.get("u1")).toMatchObject({ username: "alice", GATEWAY_NODE_ID: "n1" });
    users.remove("u1", ws);
    expect(users.size).toBe(0);
  });

  test("a second connection replaces and closes the first", () => {
    const users = new UserManager();
    const first = fakeWs();
    const second = fakeWs();
    users.add({ userId: "u1", username: "alice", ws: first.ws, GATEWAY_NODE_ID: "n1" });
    users.add({ userId: "u1", username: "alice", ws: second.ws, GATEWAY_NODE_ID: "n1" });
    expect(first.closed).toEqual([4000]);
    expect(users.get("u1")?.ws).toBe(second.ws);

    // The old socket's close handler must not evict the new connection.
    users.remove("u1", first.ws);
    expect(users.get("u1")?.ws).toBe(second.ws);
  });
});
