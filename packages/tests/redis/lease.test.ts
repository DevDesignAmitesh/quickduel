import { afterAll, describe, expect, test } from "bun:test";
import { gameServerKeys, leaseHolder, leaseScripts, parseLeaseHolder, RedisManager, rtKeys } from "@repo/redis";

// Spec 18: room ownership lease + epoch fence, against a real Redis.
const redis = RedisManager.getInstance().client;
const run = Date.now().toString(36);
const A = `t-lease-a-${run}`;
const B = `t-lease-b-${run}`;
let n = 0;
const gids: string[] = [];
const newGid = () => {
  const gid = `t-lease-${run}-${n++}`;
  gids.push(gid);
  return gid;
};
const LONG = 5_000;
const SHORT = 150;

afterAll(async () => {
  const keys = gids.flatMap((g) => [rtKeys.room(g), rtKeys.roomLease(g), rtKeys.roomEpoch(g)]);
  await redis.del(...keys, gameServerKeys.rooms(A), gameServerKeys.rooms(B));
});

async function created(gid: string, leaseMs = LONG) {
  expect(await leaseScripts.create(redis, { gid, nodeId: A, leaseMs, epochTtlSeconds: 60 })).toBe(true);
  // the snapshot the owner writes right after creating
  await redis.set(rtKeys.room(gid), JSON.stringify({ id: gid, owner: A }), "EX", 60);
}

describe("lease holder value", () => {
  test("is node:epoch and parses back, even with ':' in the node id", () => {
    expect(leaseHolder("gs-1", 3)).toBe("gs-1:3");
    expect(parseLeaseHolder("gs:eu:1:12")).toEqual({ nodeId: "gs:eu:1", epoch: 12 });
  });
});

describe("leaseScripts.create", () => {
  test("acquires epoch 1, lists the room in the node's index; a second create is refused", async () => {
    const gid = newGid();
    await created(gid);
    expect(await redis.get(rtKeys.roomLease(gid))).toBe(`${A}:1`);
    expect(await redis.get(rtKeys.roomEpoch(gid))).toBe("1");
    expect(await redis.sismember(gameServerKeys.rooms(A), gid)).toBe(1);
    const ttl = await redis.pttl(rtKeys.roomLease(gid));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(LONG);

    expect(await leaseScripts.create(redis, { gid, nodeId: B, leaseMs: LONG, epochTtlSeconds: 60 })).toBe(false);
    expect(await redis.get(rtKeys.roomLease(gid))).toBe(`${A}:1`);
  });
});

describe("leaseScripts.renew", () => {
  test("extends the owner's lease", async () => {
    const gid = newGid();
    await created(gid, 1_000);
    expect(await leaseScripts.renew(redis, { gid, nodeId: A, epoch: 1, leaseMs: LONG })).toBe(true);
    expect(await redis.pttl(rtKeys.roomLease(gid))).toBeGreaterThan(1_000);
  });

  test("re-sets a lapsed lease when nobody took over (same epoch)", async () => {
    const gid = newGid();
    await created(gid, SHORT);
    await Bun.sleep(SHORT + 100);
    expect(await redis.exists(rtKeys.roomLease(gid))).toBe(0);
    expect(await leaseScripts.renew(redis, { gid, nodeId: A, epoch: 1, leaseMs: LONG })).toBe(true);
    expect(await redis.get(rtKeys.roomLease(gid))).toBe(`${A}:1`);
  });

  test("is refused once another node took over", async () => {
    const gid = newGid();
    await created(gid, SHORT);
    await Bun.sleep(SHORT + 100);
    expect((await leaseScripts.takeover(redis, { gid, nodeId: B, leaseMs: LONG })).status).toBe("TAKEN");
    expect(await leaseScripts.renew(redis, { gid, nodeId: A, epoch: 1, leaseMs: LONG })).toBe(false);
    expect(await redis.get(rtKeys.roomLease(gid))).toBe(`${B}:2`);
  });
});

describe("leaseScripts.takeover", () => {
  test("while the lease is alive: refused, returns the holder and its remaining TTL", async () => {
    const gid = newGid();
    await created(gid);
    const res = await leaseScripts.takeover(redis, { gid, nodeId: B, leaseMs: LONG });
    expect(res.status).toBe("HELD");
    if (res.status !== "HELD") return;
    expect(res.holder).toBe(`${A}:1`);
    expect(res.pttlMs).toBeGreaterThan(0);
    expect(res.pttlMs).toBeLessThanOrEqual(LONG);
    expect(await redis.get(rtKeys.roomEpoch(gid))).toBe("1");
    expect(await redis.sismember(gameServerKeys.rooms(B), gid)).toBe(0);
  });

  test("after expiry: epoch + 1, the snapshot, the new node's index, in one step", async () => {
    const gid = newGid();
    await created(gid, SHORT);
    await Bun.sleep(SHORT + 100);
    const res = await leaseScripts.takeover(redis, { gid, nodeId: B, leaseMs: LONG });
    expect(res).toEqual({ status: "TAKEN", epoch: 2, snapshot: JSON.stringify({ id: gid, owner: A }) });
    expect(await redis.get(rtKeys.roomLease(gid))).toBe(`${B}:2`);
    expect(await redis.get(rtKeys.roomEpoch(gid))).toBe("2");
    expect(await redis.sismember(gameServerKeys.rooms(B), gid)).toBe(1);
    // the epoch lives as long as the snapshot
    expect(await redis.ttl(rtKeys.roomEpoch(gid))).toBeGreaterThan(50);
  });

  test("two servers racing for an expired lease: exactly one wins", async () => {
    const gid = newGid();
    await created(gid, SHORT);
    await Bun.sleep(SHORT + 100);
    const results = await Promise.all([
      leaseScripts.takeover(redis, { gid, nodeId: A, leaseMs: LONG }),
      leaseScripts.takeover(redis, { gid, nodeId: B, leaseMs: LONG }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["HELD", "TAKEN"]);
    expect(await redis.get(rtKeys.roomEpoch(gid))).toBe("2");
  });

  test("no snapshot: nothing to take over, nothing acquired", async () => {
    const gid = newGid();
    expect(await leaseScripts.takeover(redis, { gid, nodeId: B, leaseMs: LONG })).toEqual({ status: "NO_SNAPSHOT" });
    expect(await redis.exists(rtKeys.roomLease(gid))).toBe(0);
    expect(await redis.exists(rtKeys.roomEpoch(gid))).toBe(0);
  });
});

describe("leaseScripts.fencedFlush", () => {
  test("writes the snapshot and publishes the frames for the current epoch", async () => {
    const gid = newGid();
    await created(gid);
    const sub = redis.duplicate();
    const got: string[] = [];
    sub.on("message", (_c: string, m: string) => got.push(m));
    await sub.subscribe(`t-lease-chan-${run}`);

    const ok = await leaseScripts.fencedFlush(redis, {
      gid,
      epoch: 1,
      snapshot: { value: "v1", ttlSeconds: 60 },
      publishes: [[`t-lease-chan-${run}`, "f1"], [`t-lease-chan-${run}`, "f2"]],
    });
    expect(ok).toBe(true);
    expect(await redis.get(rtKeys.room(gid))).toBe("v1");
    for (let i = 0; i < 50 && got.length < 2; i++) await Bun.sleep(10);
    expect(got).toEqual(["f1", "f2"]);
    sub.disconnect();
  });

  test("an older epoch is refused: snapshot untouched, nothing published", async () => {
    const gid = newGid();
    await created(gid, SHORT);
    await Bun.sleep(SHORT + 100);
    await leaseScripts.takeover(redis, { gid, nodeId: B, leaseMs: LONG });
    await leaseScripts.fencedFlush(redis, { gid, epoch: 2, snapshot: { value: "from-B", ttlSeconds: 60 } });

    const sub = redis.duplicate();
    const got: string[] = [];
    sub.on("message", (_c: string, m: string) => got.push(m));
    await sub.subscribe(`t-lease-zombie-${run}`);

    const zombie = await leaseScripts.fencedFlush(redis, {
      gid,
      epoch: 1,
      snapshot: { value: "from-zombie-A", ttlSeconds: 60 },
      publishes: [[`t-lease-zombie-${run}`, "stale"]],
    });
    expect(zombie).toBe(false);
    expect(await redis.get(rtKeys.room(gid))).toBe("from-B");
    await Bun.sleep(100);
    expect(got).toEqual([]);
    sub.disconnect();
  });

  test("with nothing to write it is a plain fence check", async () => {
    const gid = newGid();
    await created(gid, SHORT);
    expect(await leaseScripts.fencedFlush(redis, { gid, epoch: 1 })).toBe(true);
    await Bun.sleep(SHORT + 100);
    await leaseScripts.takeover(redis, { gid, nodeId: B, leaseMs: LONG });
    expect(await leaseScripts.fencedFlush(redis, { gid, epoch: 1 })).toBe(false);
    expect(await leaseScripts.fencedFlush(redis, { gid, epoch: 2 })).toBe(true);
  });
});

describe("leaseScripts.release", () => {
  test("only deletes the holder's own lease; can drop the room from the index", async () => {
    const gid = newGid();
    await created(gid);
    expect(await leaseScripts.release(redis, { gid, nodeId: B, epoch: 1, dropFromIndex: false })).toBe(false);
    expect(await leaseScripts.release(redis, { gid, nodeId: A, epoch: 2, dropFromIndex: false })).toBe(false);
    expect(await redis.get(rtKeys.roomLease(gid))).toBe(`${A}:1`);

    expect(await leaseScripts.release(redis, { gid, nodeId: A, epoch: 1, dropFromIndex: false })).toBe(true);
    expect(await redis.exists(rtKeys.roomLease(gid))).toBe(0);
    expect(await redis.sismember(gameServerKeys.rooms(A), gid)).toBe(1); // kept: survivors still find it
    expect(await redis.get(rtKeys.roomEpoch(gid))).toBe("1"); // the fence stays

    await leaseScripts.release(redis, { gid, nodeId: A, epoch: 1, dropFromIndex: true });
    expect(await redis.sismember(gameServerKeys.rooms(A), gid)).toBe(0);
  });
});
