import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AddressInfo } from "node:net";
import { RoomManager } from "@repo/game-core";
import { gatewayKeys, Heartbeat, RedisManager, rtChannels, rtKeys, rtScripts, sumNodeField } from "@repo/redis";
import { ONLINE_SAMPLE, type PersistGameJob } from "@repo/validators";
import { GameServer } from "game-server/game-server";
import { createGatewayServer } from "gateway-server/server";
import { LeaderLock } from "matchmaker/leader";
import { Matchmaker } from "matchmaker/matchmaker";
import { WebSocket } from "ws";
import { cleanupTestData, createUser, type TestUser } from "../helpers/fixtures.ts";
import { startServer, type TestServer } from "../helpers/server.ts";

const run = Date.now().toString(36);
const GW1 = `t-gw1-${run}`;
const GW2 = `t-gw2-${run}`;
const GS = `t-gs-${run}`;
const GAME_MS = 4_000;

const redis = RedisManager.getInstance().client;
const router = { lookup: () => GS, size: 1 };
const jobs: PersistGameJob[] = [];
const persist = { add: async (job: PersistGameJob) => void jobs.push(job), close: async () => {} };

const gw1 = createGatewayServer(GW1, { router, getRating: async () => 1000, onlineIntervalMs: 200 });
const gw2 = createGatewayServer(GW2, { router, getRating: async () => 1000, onlineIntervalMs: 200 });
const gameServer = new GameServer({ nodeId: GS, persist, tickMs: 50, keepEndedMs: 2_000 });
const matchmaker = new Matchmaker({ router, durationMs: GAME_MS });

let api: TestServer;
let alice: TestUser;
let bob: TestUser;
let carol: TestUser;
const urls: Record<string, string> = {};
const clients: Client[] = [];

/** A websocket that buffers every frame, so tests can wait for one that already arrived. */
class Client {
  readonly frames: any[] = [];
  private waiters: { match: (f: any) => boolean; resolve: (f: any) => void }[] = [];
  closeCode: number | null = null;

  constructor(readonly ws: WebSocket) {
    ws.on("message", (data) => {
      const f = JSON.parse(String(data));
      this.frames.push(f);
      this.waiters = this.waiters.filter((w) => (w.match(f) ? (w.resolve(f), false) : true));
    });
    ws.on("close", (code) => (this.closeCode = code));
  }

  static open(gateway: string, user: TestUser): Promise<Client> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${urls[gateway]}/?token=bearer ${user.token}`);
      const client = new Client(ws);
      clients.push(client);
      ws.once("open", () => resolve(client));
      ws.once("error", reject);
    });
  }

  send(t: string, d?: unknown) {
    this.ws.send(JSON.stringify(d === undefined ? { t } : { t, d }));
  }

  /** Next frame of type `t` (matching `pred`) received after `from` (index into frames). */
  next(t: string, pred: (f: any) => boolean = () => true, from = 0, timeoutMs = 3_000): Promise<any> {
    const match = (f: any) => f.t === t && pred(f);
    const seen = this.frames.slice(from).find(match);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${t}; got ${JSON.stringify(this.frames.map((f) => f.t))}`)), timeoutMs);
      this.waiters.push({ match, resolve: (f) => (clearTimeout(timer), resolve(f)) });
    });
  }

  mark(): number {
    return this.frames.length;
  }

  /** Closes and waits for the close event (Bun's ws client may already have fired it). */
  close(): Promise<void> {
    if (this.closeCode !== null || this.ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          this.ws.terminate();
        } catch {}
        resolve();
      }, 1_000);
      this.ws.once("close", () => (clearTimeout(timer), resolve()));
      this.ws.close();
    });
  }
}

const solve = (q: { topOperand: number; bottomOperand: number; operator: string }) =>
  ({ "+": q.topOperand + q.bottomOperand, "-": q.topOperand - q.bottomOperand, "*": q.topOperand * q.bottomOperand, "/": q.topOperand / q.bottomOperand })[q.operator]!;

const waitFor = async (check: () => boolean | Promise<boolean>, ms = 3_000) => {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) throw new Error("condition not met in time");
    await Bun.sleep(20);
  }
};

async function listen(gw: ReturnType<typeof createGatewayServer>, id: string) {
  await new Promise<void>((resolve) => gw.server.listen(0, resolve));
  await gw.start();
  urls[id] = `ws://127.0.0.1:${(gw.server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  api = await startServer();
  [alice, bob, carol] = await Promise.all([createUser(api, "rta"), createUser(api, "rtb"), createUser(api, "rtc")]);
  await listen(gw1, GW1);
  await listen(gw2, GW2);
  await gameServer.start();
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await Promise.all([gw1.close(), gw2.close(), gameServer.stop()]);
  // No worker in tests: clear what it would have cleared.
  const ids = [alice, bob, carol].filter(Boolean).map((u) => u.id);
  await redis.del(...ids.flatMap((id) => [rtKeys.userState(id), rtKeys.userName(id), rtKeys.presence(id)]));
  await redis.zrem(rtKeys.pool(), ...ids);
  await redis.zrem(rtKeys.joined(), ...ids);
  await cleanupTestData();
  await api.stop();
});

describe("gateway", () => {
  test("connect: CONNECTED, ONLINE, presence; bad frames get BAD_FRAME", async () => {
    const c = await Client.open(GW1, carol);
    expect(await c.next("CONNECTED")).toEqual({ t: "CONNECTED", d: { username: carol.username, nodeId: GW1 } });
    expect((await c.next("ONLINE")).d.count).toBeGreaterThanOrEqual(1);
    await waitFor(async () => (await redis.get(rtKeys.presence(carol.id))) === GW1);

    c.send("NOPE");
    expect((await c.next("ERROR")).d.code).toBe("BAD_FRAME");
    c.ws.send("x".repeat(3000)); // over 2 KB: dropped silently
    const m = c.mark();
    c.send("PING");
    await c.next("PONG", undefined, m);
    expect(c.frames.slice(m).some((f) => f.t === "ERROR")).toBe(false);

    await c.close();
    await waitFor(async () => (await redis.exists(rtKeys.presence(carol.id))) === 0);
  });

  test("two tabs on one account: the second gets ALREADY_SEARCHING, the search survives the first tab closing", async () => {
    const tab1 = await Client.open(GW1, carol);
    tab1.send("MM_SEARCH");
    await tab1.next("MM_SEARCHING");

    const tab2 = await Client.open(GW2, carol);
    await tab2.next("MM_SEARCHING"); // told on connect that a search is running
    await waitFor(() => tab1.closeCode === 4000); // kicked from the other gateway
    const m = tab2.mark();
    tab2.send("MM_SEARCH");
    expect((await tab2.next("ERROR", undefined, m)).d.code).toBe("ALREADY_SEARCHING");

    await Bun.sleep(100); // let gw1 process tab1's disconnect
    expect(await redis.get(rtKeys.userState(carol.id))).toBe("searching");
    expect(await redis.get(rtKeys.presence(carol.id))).toBe(GW2);

    tab2.send("MM_CANCEL");
    await tab2.next("MM_CANCELLED");
    expect(await redis.exists(rtKeys.userState(carol.id))).toBe(0);
    expect(await redis.zscore(rtKeys.pool(), carol.id)).toBeNull();

    // Disconnecting while searching cancels the search.
    const m2 = tab2.mark();
    tab2.send("MM_SEARCH");
    await tab2.next("MM_SEARCHING", undefined, m2);
    await tab2.close();
    await waitFor(async () => (await redis.exists(rtKeys.userState(carol.id))) === 0);
  });

  test("ANSWER for a game the user is not in is refused", async () => {
    const c = await Client.open(GW1, carol);
    c.send("ANSWER", { gid: crypto.randomUUID(), qid: "0", answer: 1 });
    expect((await c.next("ERROR")).d.code).toBe("NOT_IN_GAME");
    await c.close();
  });
});

describe("full duel", () => {
  test("match, answer, refresh mid-question, game ends on time and is queued for persistence", async () => {
    const a = await Client.open(GW1, alice);
    const b = await Client.open(GW2, bob);
    a.send("MM_SEARCH");
    await a.next("MM_SEARCHING");
    b.send("MM_SEARCH");
    await b.next("MM_SEARCHING");

    const { matched } = await matchmaker.tick();
    const match = matched.find((m) => m.players.includes(alice.id));
    expect([...(match?.players ?? [])].sort()).toEqual([alice.id, bob.id].sort());
    const gid = match!.gid;
    expect(await redis.get(rtKeys.userState(alice.id))).toBe(`playing:${gid}`);

    // MATCH_FOUND + first QUESTION + STATE, on both gateways.
    const found = await a.next("MATCH_FOUND");
    expect(found.d).toMatchObject({ gid, opponent: { uid: bob.id, username: bob.username } });
    expect((await b.next("MATCH_FOUND")).d.opponent.username).toBe(alice.username);
    const q0 = (await a.next("QUESTION")).d.question;
    expect(q0.index).toBe(0);
    expect(q0).not.toHaveProperty("answer");
    expect(q0).not.toHaveProperty("seed");
    await a.next("STATE");
    await b.next("STATE");

    // Too fast, then wrong, then right.
    let m = a.mark();
    a.send("ANSWER", { gid, qid: q0.id, answer: solve(q0) });
    expect((await a.next("ERROR", undefined, m)).d.code).toBe("TOO_FAST");
    await Bun.sleep(200);
    m = a.mark();
    a.send("ANSWER", { gid, qid: q0.id, answer: solve(q0) + 1 });
    expect((await a.next("ANSWER_RESULT", undefined, m)).d.ok).toBe(false);
    m = a.mark();
    const mb = b.mark();
    a.send("ANSWER", { gid, qid: q0.id, answer: solve(q0) });
    expect((await a.next("ANSWER_RESULT", undefined, m)).d.ok).toBe(true);
    // The game server echoed rxTs on both scored replies, so the gateway timed both round trips
    // (TOO_FAST is an error frame: not an answer reply, not timed).
    const timed = [gw1, gw2].map((g) => g.metrics().answerLatencyMs);
    expect(timed.reduce((n, t) => n + t.count, 0)).toBe(2);
    expect(timed.find((t) => t.count === 2)!.p99!).toBeLessThan(1_000);
    const q1 =(await a.next("QUESTION", (f) => f.d.question.index === 1, m)).d.question;
    const state = await b.next("STATE", (f) => f.d.players.some((p: any) => p.uid === alice.id && p.correct === 1), mb);
    expect(state.d.players.find((p: any) => p.uid === alice.id)).toMatchObject({ correct: 1, wrong: 1 });

    // Refresh: the opponent sees the disconnect, the new socket resumes the same question.
    const mb2 = b.mark();
    await a.close();
    await b.next("STATE", (f) => f.d.players.some((p: any) => p.uid === alice.id && !p.connected), mb2);
    const a2 = await Client.open(GW1, alice);
    expect((await a2.next("MATCH_FOUND")).d.gid).toBe(gid);
    expect((await a2.next("QUESTION")).d.question).toEqual(q1);
    await b.next("STATE", (f) => f.d.players.every((p: any) => p.connected), mb2);

    // Snapshot is kept up to date.
    const snap = JSON.parse((await redis.get(rtKeys.room(gid)))!);
    expect(snap.players[alice.id].correct).toBe(1);

    // Game ends on time.
    const endA = await a2.next("GAME_END", undefined, 0, GAME_MS + 2_000);
    const endB = await b.next("GAME_END", undefined, 0, 2_000);
    expect(endA.d).toMatchObject({ gid, outcome: "win", winnerId: alice.id });
    expect(endB.d.outcome).toBe("loss");

    const job = jobs.find((j) => j.gid === gid);
    expect(job).toMatchObject({ gid, mode: "SPRINT_DUEL", winnerId: alice.id });
    expect(job!.players.find((p) => p.uid === alice.id)).toMatchObject({ outcome: "WIN", correct: 1, wrong: 1 });
    expect(jobs.filter((j) => j.gid === gid)).toHaveLength(1);
    expect(await redis.ttl(rtKeys.room(gid))).toBeGreaterThan(0);

    // Answers after the end are refused.
    a2.send("ANSWER", { gid, qid: q1.id, answer: solve(q1) });
    // (the gateway forgot the game on GAME_END)
    expect((await a2.next("ERROR")).d.code).toBe("NOT_IN_GAME");
  }, 15_000);
});

describe("matchmaker", () => {
  const fake = (): string => crypto.randomUUID();
  const sink = `t-sink-${run}`;
  const sinkRouter = { lookup: () => sink, size: 1 };
  const created: any[] = [];
  let sub: ReturnType<typeof redis.duplicate>;

  beforeAll(async () => {
    sub = redis.duplicate();
    sub.on("message", (_c: string, raw: string) => created.push(JSON.parse(raw)));
    await sub.subscribe(rtChannels.gameServer(sink));
  });

  afterAll(async () => {

    sub.disconnect();
  });

  async function enqueue(rating: number) {
    const uid = fake();
    expect(await rtScripts.searchJoin(redis, { userId: uid, username: `f${rating}`, rating })).toBe("JOINED");
    return uid;
  }

  async function cleanup(uids: string[]) {
    await redis.del(...uids.flatMap((u) => [rtKeys.userState(u), rtKeys.userName(u)]));
    await redis.zrem(rtKeys.pool(), ...uids);
    await redis.zrem(rtKeys.joined(), ...uids);
  }

  test("two matchmakers ticking at once never double-match anyone", async () => {
    const uids = await Promise.all(Array.from({ length: 8 }, (_, i) => enqueue(5000 + i)));
    const mm1 = new Matchmaker({ router: sinkRouter });
    const mm2 = new Matchmaker({ router: sinkRouter });
    const [r1, r2] = await Promise.all([mm1.tick(), mm2.tick()]);
    const players = [...r1.matched, ...r2.matched].flatMap((m) => m.players).filter((p) => uids.includes(p));
    expect(new Set(players).size).toBe(players.length);
    expect(players.length).toBe(8);
    await waitFor(() => created.filter((c) => c.d.players.some((p: any) => uids.includes(p.uid))).length === 4);
    await cleanup(uids);
  });

  test("ghosts (no state key) are removed from the queue", async () => {
    const ghost = fake();
    await redis.zadd(rtKeys.pool(), 7000, ghost);
    await redis.zadd(rtKeys.joined(), Date.now(), ghost);
    const { ghosts } = await new Matchmaker({ router: sinkRouter }).tick();
    expect(ghosts).toContain(ghost);
    expect(await redis.zscore(rtKeys.pool(), ghost)).toBeNull();
    expect(await redis.zscore(rtKeys.joined(), ghost)).toBeNull();
  });

  test("a CREATE_ROOM nobody receives puts both players back in the queue", async () => {
    const [x, y] = [await enqueue(9000), await enqueue(9001)];
    const nobody = { lookup: () => `t-nobody-${run}`, size: 1 };
    const { matched } = await new Matchmaker({ router: nobody }).tick();
    expect(matched.some((m) => m.players.includes(x))).toBe(false);
    expect(await redis.get(rtKeys.userState(x))).toBe("searching");
    expect(await redis.zscore(rtKeys.pool(), y)).toBe("9001");
    await cleanup([x, y]);
  });

  test("claim_pair fails if either player cancelled", async () => {
    const [x, y] = [await enqueue(11000), await enqueue(11001)];
    expect(await rtScripts.searchCancel(redis, y)).toBe(true);
    expect(await rtScripts.claimPair(redis, x, y, fake())).toBe(false);
    expect(await redis.get(rtKeys.userState(x))).toBe("searching");
    await cleanup([x, y]);
  });

  test("leader lock: one holder; another takes over after release", async () => {
    const key = `t-lock-${run}`;
    const one = new LeaderLock("mm-a", redis, 3000, key);
    const two = new LeaderLock("mm-b", redis, 3000, key);
    expect(await one.step()).toBe(true);
    expect(await two.step()).toBe(false);
    expect(await one.step()).toBe(true); // renews
    await one.release();
    expect(await two.step()).toBe(true);
    expect(await one.step()).toBe(false);
    await redis.del(key);
  });
});

describe("online count", () => {
  test("sums live gateway heartbeats; a dead gateway drops out", async () => {
    const ids = [`t-oc1-${run}`, `t-oc2-${run}`];
    const beats = ids.map(
      (nodeId, i) =>
        new Heartbeat({
          key: gatewayKeys.node(nodeId),
          setKey: gatewayKeys.nodes(),
          nodeId,
          ttlSeconds: 15,
          intervalMs: 60_000,
          record: () => ({ connections: (i + 1) * 10 }),
        }),
    );
    await Promise.all(beats.map((b) => b.start()));
    const sum = () => sumNodeField(redis, gatewayKeys.nodes(), gatewayKeys.node, "connections");
    const base = await sumNodeField(redis, gatewayKeys.nodes(), gatewayKeys.node, "connections", ids);
    expect(await sum()).toBe(base + 30);
    await redis.del(gatewayKeys.node(ids[1]!)); // as if it crashed and its key expired
    expect(await sum()).toBe(base + 10);
    await Promise.all(beats.map((b) => b.stop()));
  });


  test("ONLINE carries usernames: local users plus other gateways' samples, capped", async () => {
    const nodeId = `t-oc3-${run}`;
    const remote = Array.from({ length: 40 }, (_, i) => `remote-${run}-${i}`);
    const beat = new Heartbeat({
      key: gatewayKeys.node(nodeId),
      setKey: gatewayKeys.nodes(),
      nodeId,
      ttlSeconds: 15,
      intervalMs: 60_000,
      record: () => ({ connections: remote.length, users: remote }),
    });
    await beat.start();
    try {
      const c = await Client.open(GW1, carol);
      const f = await c.next("ONLINE", (f) => f.d.users.some((u: string) => u.startsWith(`remote-${run}`)));
      expect(f.d.users).toContain(carol.username); // local users come first, never cut
      expect(f.d.users.length).toBeLessThanOrEqual(ONLINE_SAMPLE);
      expect(new Set(f.d.users).size).toBe(f.d.users.length);
      expect(f.d.count).toBeGreaterThanOrEqual(remote.length + 1);
      await c.close();
    } finally {
      await beat.stop();
    }
  });
});

describe("game server keeps players' state alive", () => {
  test("re-arms playing:{gid} every 30 s while the room runs, and only that value", async () => {
    const gs = new GameServer({ nodeId: `t-gs-ttl-${run}`, persist });
    const [p1, p2] = [crypto.randomUUID(), crypto.randomUUID()];
    const gid = crypto.randomUUID();
    await redis.set(rtKeys.userState(p1), `playing:${gid}`, "EX", 5);
    await redis.set(rtKeys.userState(p2), "playing:another-game", "EX", 5);
    await gs.handle({
      t: "CREATE_ROOM",
      d: { gid, seed: 1, durationMs: 600_000, players: [{ uid: p1, rating: 1000 }, { uid: p2, rating: 1000 }] },
    });

    await gs.tick(Date.now() + 1_000); // too soon
    expect(await redis.ttl(rtKeys.userState(p1))).toBeLessThanOrEqual(5);
    await gs.tick(Date.now() + 31_000);
    expect(await redis.ttl(rtKeys.userState(p1))).toBeGreaterThan(100);
    expect(await redis.ttl(rtKeys.userState(p2))).toBeLessThanOrEqual(5); // not ours

    RoomManager.getInstance().deleteRoom(gid);
    await redis.del(rtKeys.userState(p1), rtKeys.userState(p2), rtKeys.room(gid));
  });
});
