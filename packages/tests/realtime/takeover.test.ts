import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PlayerManager, QuestionManager, RoomManager } from "@repo/game-core";
import {
  gameServerKeys,
  gameServerTtl,
  GameServerRing,
  HashRing,
  Heartbeat,
  RedisManager,
  rtChannels,
  rtKeys,
} from "@repo/redis";
import type { PersistGameJob } from "@repo/validators";
import { GameServer } from "game-server/game-server";

// Spec 18: two game servers in one process (each with its own game-core state) on a real
// Redis. Players are fake: their presence points at a gateway channel this test listens on.

const redis = RedisManager.getInstance().client;
const run = Date.now().toString(36);
const GW = `t-takeover-gw-${run}`;
const SEED = 4242;
const questions = QuestionManager.getInstance();

const jobs: PersistGameJob[] = [];
const persist = { add: async (job: PersistGameJob) => void jobs.push(job), close: async () => {} };

type Node = { id: string; gs: GameServer; hb: Heartbeat; ring: GameServerRing };
const nodes: Node[] = [];
const gids: string[] = [];
const uids: string[] = [];

/** Frames the fake gateway received: one entry per recipient. */
const delivered: { uid: string; at: number; f: any }[] = [];
let sub: ReturnType<typeof redis.duplicate>;

beforeAll(async () => {
  sub = redis.duplicate();
  sub.on("message", (_c: string, raw: string) => {
    const msg = JSON.parse(raw);
    if (msg.t !== "DELIVER") return;
    const f = JSON.parse(msg.d.frame);
    for (const uid of msg.d.to) delivered.push({ uid, at: Date.now(), f });
  });
  await sub.subscribe(rtChannels.gateway(GW));
});

afterAll(async () => {
  for (const n of nodes) {
    await n.gs.stop();
    await n.hb.stop();
  }
  sub.disconnect();
  await redis.del(
    ...gids.flatMap((g) => [rtKeys.room(g), rtKeys.roomLease(g), rtKeys.roomEpoch(g)]),
    ...uids.map(rtKeys.presence),
    ...nodes.map((n) => gameServerKeys.rooms(n.id)),
  );
});

/** A game server + heartbeat whose ring only sees `peers` (not a dev server on the same Redis). */
async function startNode(id: string, peers: string[]): Promise<Node> {
  const rooms = new RoomManager();
  const players = new PlayerManager(rooms);
  const ring = new GameServerRing(redis, 200, { filter: (n) => peers.includes(n) });
  const gs = new GameServer({ nodeId: id, persist, redis, rooms, players, ring, tickMs: 50, keepEndedMs: 3_000 });
  const hb = new Heartbeat({
    key: gameServerKeys.node(id),
    setKey: gameServerKeys.nodes(),
    nodeId: id,
    ttlSeconds: gameServerTtl.node,
    intervalMs: gameServerTtl.heartbeat * 1000,
    redis,
  });
  await gs.start();
  await hb.start();
  const node = { id, gs, hb, ring };
  nodes.push(node);
  return node;
}

async function startPair(tag: string): Promise<[Node, Node]> {
  const a = `t-gs-${tag}-a-${run}`;
  const b = `t-gs-${tag}-b-${run}`;
  const pair = await Promise.all([startNode(a, [a, b]), startNode(b, [a, b])]);
  await waitFor(() => pair.every((n) => n.ring.nodes.length === 2), 3_000);
  return pair;
}

/** A game id the two-node ring gives to `owner`. */
function gidOwnedBy(owner: string, other: string): string {
  const ring = new HashRing([owner, other]);
  for (;;) {
    const gid = crypto.randomUUID();
    if (ring.lookup(gid) === owner) {
      gids.push(gid);
      return gid;
    }
  }
}

async function players(): Promise<[string, string]> {
  const pair: [string, string] = [crypto.randomUUID(), crypto.randomUUID()];
  uids.push(...pair);
  await Promise.all(pair.map((uid) => redis.set(rtKeys.presence(uid), GW, "EX", 120)));
  return pair;
}

async function createRoom(node: Node, gid: string, [p1, p2]: [string, string], durationMs: number) {
  await node.gs.handle({
    t: "CREATE_ROOM",
    d: {
      gid,
      seed: SEED,
      durationMs,
      players: [
        { uid: p1, rating: 1000, username: "p1" },
        { uid: p2, rating: 1100, username: "p2" },
      ],
    },
  });
}

const answerOf = (index: number) => questions.getQuestion(SEED, index).answer;

function answer(node: Node, gid: string, uid: string, qIndex: number, correct = true) {
  return node.gs.handle({
    t: "ANSWER",
    d: { uid, gid, qid: String(qIndex), answer: correct ? answerOf(qIndex) : answerOf(qIndex) + 1, rxTs: Date.now() },
  });
}

async function waitFor(check: () => boolean | Promise<boolean>, ms: number) {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) throw new Error("condition not met in time");
    await Bun.sleep(20);
  }
}

const framesFor = (uid: string, t: string, from = 0) =>
  delivered.slice(from).filter((d) => d.uid === uid && d.f.t === t && d.f.d.gid !== undefined);

/** First frame of type `t` for `uid` delivered at index >= `from`, waiting for pub/sub if needed. */
async function frame(uid: string, t: string, from = 0, ms = 2_000) {
  await waitFor(() => framesFor(uid, t, from).length > 0, ms);
  return framesFor(uid, t, from)[0]!;
}

const snapshot = async (gid: string) => JSON.parse((await redis.get(rtKeys.room(gid)))!);

/** Stops a node the way a crash would: no lease release, heartbeat key left to expire. */
async function crash(node: Node) {
  node.hb.halt();
  await node.gs.stop();
}

/** MIN_ANSWER_MS is 150: wait before each answer. */
const think = () => Bun.sleep(170);

describe("crash takeover", () => {
  test("B takes over A's duel within ~5 s; same question and scores, original end time, one persist job", async () => {
    const [A, B] = await startPair("crash");
    const gid = gidOwnedBy(A.id, B.id);
    const [p1, p2] = await players();
    await createRoom(A, gid, [p1, p2], 12_000);
    const endAt = (await frame(p1, "MATCH_FOUND")).f.d.endAt;

    await think();
    await answer(A, gid, p1, 0); // p1: 1 correct, on question 1
    await answer(A, gid, p2, 0, false); // p2: 1 wrong, still on question 0
    await think();
    const q = delivered.length;
    await answer(A, gid, p1, 1); // p1: 2 correct, on question 2
    expect((await frame(p1, "QUESTION", q)).f.d.question.index).toBe(2);

    const mark = delivered.length;
    const crashedAt = Date.now();
    await crash(A);

    await waitFor(() => B.gs.holds(gid), 8_000);
    const tookMs = Date.now() - crashedAt;
    expect(tookMs).toBeLessThan(6_500);
    expect(B.gs.epochOf(gid)).toBe(2);
    expect(await redis.get(rtKeys.roomLease(gid))).toBe(`${B.id}:2`);

    // Both players are told where they are again, by B.
    expect((await frame(p1, "MATCH_FOUND", mark)).f.d.endAt).toBe(endAt);
    expect((await frame(p1, "QUESTION", mark)).f.d.question.index).toBe(2);
    expect((await frame(p2, "QUESTION", mark)).f.d.question.index).toBe(0);
    const state = (await frame(p2, "STATE", mark)).f.d;
    expect(state.endAt).toBe(endAt);
    expect(state.players.find((p: any) => p.uid === p1)).toMatchObject({ correct: 2, wrong: 0 });
    expect(state.players.find((p: any) => p.uid === p2)).toMatchObject({ correct: 0, wrong: 1 });
    const snap = await snapshot(gid);
    expect(snap).toMatchObject({ owner: B.id, epoch: 2, seed: SEED, endAt });

    // The duel goes on: the gateway now routes to B (the ring owner).
    await think();
    const before = delivered.length;
    await answer(B, gid, p1, 2);
    expect((await frame(p1, "ANSWER_RESULT", before)).f.d).toMatchObject({ qid: "2", ok: true });
    expect((await frame(p1, "QUESTION", before)).f.d.question.index).toBe(3);

    // It ends on the original end time, saved exactly once.
    await waitFor(() => framesFor(p1, "GAME_END").length > 0, endAt - Date.now() + 3_000);
    const end = framesFor(p1, "GAME_END")[0]!;
    expect(end.at).toBeGreaterThanOrEqual(endAt);
    expect(end.f.d.winnerId).toBe(p1);
    expect(end.f.d.scores.find((s: any) => s.uid === p1).correct).toBe(3);

    const saved = jobs.filter((j) => j.gid === gid);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.endedAt).toBeGreaterThanOrEqual(endAt);
    expect(saved[0]!.players.find((p) => p.uid === p1)).toMatchObject({ correct: 3, ratingBefore: 1000, username: "p1" });

    // Over: no lease, in nobody's index.
    await waitFor(async () => (await redis.exists(rtKeys.roomLease(gid))) === 0, 1_000);
    expect(await redis.sismember(gameServerKeys.rooms(A.id), gid)).toBe(0);
    expect(await redis.sismember(gameServerKeys.rooms(B.id), gid)).toBe(0);
  }, 30_000);
});

describe("zombie owner", () => {
  test("a paused A that wakes after B took over can't overwrite B's room or queue stale scores", async () => {
    const [A, B] = await startPair("zombie");
    const gidAnswer = gidOwnedBy(A.id, B.id);
    const gidFinish = gidOwnedBy(A.id, B.id);
    const pa = await players();
    const pf = await players();
    await createRoom(A, gidAnswer, pa, 20_000);
    await createRoom(A, gidFinish, pf, 20_000);
    await think();
    await answer(A, gidAnswer, pa[0], 0);

    // A "freezes" (here: stops; its memory keeps the rooms), B takes both over.
    await crash(A);
    await waitFor(() => B.gs.holds(gidAnswer) && B.gs.holds(gidFinish), 8_000);
    await think();
    await answer(B, gidAnswer, pa[0], 1); // B moves the game on: p1 has 2 correct
    const bSnapshot = await redis.get(rtKeys.room(gidAnswer));
    expect(JSON.parse(bSnapshot!)).toMatchObject({ owner: B.id, epoch: 2 });

    // A wakes up and handles an answer it had buffered (p1 on question 1, as A last knew).
    const mark = delivered.length;
    expect(A.gs.holds(gidAnswer)).toBe(true);
    await answer(A, gidAnswer, pa[0], 1);
    expect(A.gs.holds(gidAnswer)).toBe(false); // refused -> dropped from A's memory
    expect(await redis.get(rtKeys.room(gidAnswer))).toBe(bSnapshot); // B's state untouched
    await Bun.sleep(150);
    expect(delivered.slice(mark).filter((d) => d.f.d?.gid === gidAnswer)).toEqual([]); // nothing from A reached players

    // A's ticker wakes up past the end time of the other room: it must not finish it.
    const endAt = (await snapshot(gidFinish)).endAt;
    await A.gs.tick(endAt + 1);
    expect(A.gs.holds(gidFinish)).toBe(false);
    expect(jobs.filter((j) => j.gid === gidFinish)).toEqual([]);
    expect(B.gs.holds(gidFinish)).toBe(true);
    expect(await redis.get(rtKeys.roomLease(gidFinish))).toBe(`${B.id}:2`);
  }, 30_000);
});

describe("ring changes while the owner is healthy", () => {
  test("a message reaching a server that doesn't hold the room is forwarded to the live owner", async () => {
    const [A, B] = await startPair("join");
    const gid = gidOwnedBy(A.id, B.id);
    const [p1, p2] = await players();
    await createRoom(A, gid, [p1, p2], 20_000);
    await think();

    // As if the ring moved the game to B (say B just joined): the gateway sends B the answer.
    const mark = delivered.length;
    await answer(B, gid, p1, 0);
    expect((await frame(p1, "ANSWER_RESULT", mark)).f.d).toMatchObject({ qid: "0", ok: true });

    expect(B.gs.holds(gid)).toBe(false);
    expect(A.gs.holds(gid)).toBe(true);
    expect(await redis.get(rtKeys.roomLease(gid))).toBe(`${A.id}:1`);
    expect((await snapshot(gid)).players[p1].correct).toBe(1);
  }, 15_000);
});

describe("clean shutdown", () => {
  test("A gives its leases back on SIGTERM: B takes over at once, not after ~5 s", async () => {
    const [A, B] = await startPair("drain");
    const gid = gidOwnedBy(A.id, B.id);
    const [p1, p2] = await players();
    await createRoom(A, gid, [p1, p2], 20_000);
    await think();
    await answer(A, gid, p1, 0);

    const stateMark = delivered.length;
    const t0 = Date.now();
    await A.gs.releaseAll();
    await A.hb.stop();
    await waitFor(() => B.gs.holds(gid), 4_000);
    expect(Date.now() - t0).toBeLessThan(2_500);
    expect(B.gs.epochOf(gid)).toBe(2);
    await A.gs.stop();

    // B re-sent the state it loaded: p1's answer made before the handover is there.
    const state = (await frame(p2, "STATE", stateMark)).f.d;
    expect(state.players.find((p: any) => p.uid === p1).correct).toBe(1);
  }, 15_000);
});
