import { afterAll, describe, expect, test } from "bun:test";
import { CacheManager, RedisManager, cacheKeys } from "@repo/redis";

const cache = CacheManager.getInstance();
const redis = RedisManager.getInstance();
const prefix = `test:${Date.now().toString(36)}:`;
const key = (k: string) => prefix + k;

afterAll(async () => {
  const keys = await redis.client.keys(`${prefix}*`);
  if (keys.length) await redis.client.del(...keys);
});

describe("RedisManager", () => {
  test("is a singleton with a working client", async () => {
    expect(RedisManager.getInstance()).toBe(redis);
    expect(await redis.client.ping()).toBe("PONG");
  });

  test("createConnection gives a separate connection", async () => {
    const conn = redis.createConnection();
    expect(conn).not.toBe(redis.client);
    expect(await conn.ping()).toBe("PONG");
    await conn.quit();
  });

  test("pub/sub works over dedicated connections", async () => {
    const sub = redis.createConnection();
    const channel = key("chan");
    const got = new Promise<string>((resolve) => sub.on("message", (_c, msg) => resolve(msg)));
    await sub.subscribe(channel);
    await redis.client.publish(channel, "hello");
    expect(await got).toBe("hello");
    await sub.quit();
  });
});

describe("CacheManager", () => {
  test("is a singleton", () => {
    expect(CacheManager.getInstance()).toBe(cache);
  });

  test("set/get round-trips JSON with a TTL", async () => {
    await cache.set(key("a"), { n: 1, list: [1, 2] }, 30);
    expect(await cache.get(key("a"))).toEqual({ n: 1, list: [1, 2] });
    const ttl = await redis.client.ttl(key("a"));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(30);
  });

  test("get on a missing key or bad JSON -> null", async () => {
    expect(await cache.get(key("missing"))).toBeNull();
    await redis.client.set(key("bad"), "{not json");
    expect(await cache.get(key("bad"))).toBeNull();
  });

  test("del removes several keys and ignores an empty list", async () => {
    await cache.set(key("d1"), 1, 30);
    await cache.set(key("d2"), 2, 30);
    await cache.del(key("d1"), key("d2"));
    expect(await cache.get(key("d1"))).toBeNull();
    expect(await cache.get(key("d2"))).toBeNull();
    await cache.del(); // no throw
  });

  test("remember loads once, then serves the cache", async () => {
    let calls = 0;
    const load = async () => ({ calls: ++calls });
    expect(await cache.remember(key("r"), 30, load)).toEqual({ calls: 1 });
    expect(await cache.remember(key("r"), 30, load)).toEqual({ calls: 1 });
    expect(calls).toBe(1);
  });

  test("remember does not cache null (e.g. user not found)", async () => {
    let calls = 0;
    const load = async () => (calls++, null);
    await cache.remember(key("n"), 30, load);
    await cache.remember(key("n"), 30, load);
    expect(calls).toBe(2);
  });

  test("Dates come back as strings (why services return ISO strings)", async () => {
    await cache.set(key("date"), { at: new Date(0) }, 30);
    expect(await cache.get(key("date"))).toEqual({ at: "1970-01-01T00:00:00.000Z" });
  });
});

describe("cacheKeys", () => {
  test("search keys are case-insensitive", () => {
    expect(cacheKeys.userSearch("Bob")).toBe(cacheKeys.userSearch("bob"));
  });
});
