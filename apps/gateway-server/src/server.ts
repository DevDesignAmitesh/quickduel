import { createServer, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import {
  gameIdFromState,
  GameServerRing,
  gatewayKeys,
  LatencyHistogram,
  RateCounter,
  RedisManager,
  RollingWindow,
  rtChannels,
  rtKeys,
  rtScripts,
  nodeRecords,
  rtTtl,
} from "@repo/redis";
import {
  clientMessageSchema,
  frame,
  gatewayMessageSchema,
  message,
  ONLINE_SAMPLE,
  parseMessage,
  type ClientMessage,
  type GameServerMessage,
  type GatewayMessage,
} from "@repo/validators";
import type { Redis } from "ioredis";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { tokenFromUrl, verifyToken } from "./lib/jwt.ts";
import { TokenBucket } from "./lib/rate-limit.ts";
import { getSprintRating } from "./ratings.ts";
import { UserManager, type ConnectedUser } from "./users.ts";

export const MAX_FRAME_BYTES = 2048;
export const RATE_PER_SEC = 10;
export const RATE_BURST = 20;

/** Anything that can name the game server owning a game. */
export type GameRouter = {
  lookup(gameId: string): string | null;
  start?(): Promise<void>;
  stop?(): void;
};

export type GatewayOptions = {
  redis?: Redis;
  /** default: the consistent-hash ring of live game servers */
  router?: GameRouter;
  /** default: SPRINT_DUEL rating from Postgres */
  getRating?: (userId: string) => Promise<number>;
  pingIntervalMs?: number;
  onlineIntervalMs?: number;
};

/** Verifies the `?token=bearer <jwt>`; the token carries the username, so no DB query. */
function authenticate(req: IncomingMessage): { userId: string; username: string } | null {
  const token = tokenFromUrl(req.url);
  return token ? verifyToken(token) : null;
}

function reject(socket: Duplex, status: 401, message: string) {
  const lines = [
    `HTTP/1.1 ${status} ${message}`,
    "Connection: close",
    "Content-Type: text/plain",
    `Content-Length: ${Buffer.byteLength(message)}`,
    "",
    message,
  ];
  socket.end(lines.join("\r\n"));
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/**
 * Websocket gateway (spec 13 §1). Holds user sockets, forwards client actions
 * to Redis / the owning game server, and delivers frames published to `gw:{nodeId}`.
 * Call `start()` to subscribe and start timers; sockets work without it.
 */
export function createGatewayServer(nodeId: string, opts: GatewayOptions = {}) {
  const redis = opts.redis ?? RedisManager.getInstance().client;
  const router: GameRouter = opts.router ?? new GameServerRing(redis);
  const getRating = opts.getRating ?? getSprintRating;
  const pingIntervalMs = opts.pingIntervalMs ?? 10_000;
  const onlineIntervalMs = opts.onlineIntervalMs ?? 5_000;

  const users = new UserManager();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const alive = new WeakSet<WebSocket>();
  let subscriber: Redis | null = null;
  let onlineTimer: ReturnType<typeof setInterval> | null = null;
  /** users on the other gateways, as of the last online tick */
  let otherNodesOnline = 0;
  /** usernames sampled from the other gateways' heartbeats, as of the last online tick */
  let otherNodesUsers: string[] = [];

  // ---------- metrics ----------
  const msgsIn = new RateCounter();
  const msgsOut = new RateCounter();
  /** gateway received ANSWER -> gateway forwards ANSWER_RESULT, last 60 s */
  const answerLatency = new RollingWindow(60_000);

  function send(ws: WebSocket, data: string) {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(data);
    msgsOut.add();
  }

  /** This node's numbers for `metrics:{nodeId}`; the histogram lets /admin/metrics merge nodes. */
  function metrics() {
    const samples = answerLatency.values();
    const sorted = [...samples].sort((a, b) => a - b);
    const pick = (p: number) =>
      sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]! : null;
    return {
      sockets: wss.clients.size,
      users: users.size,
      msgsInPerSec: msgsIn.perSecond(),
      msgsOutPerSec: msgsOut.perSecond(),
      answerLatencyMs: { count: sorted.length, p50: pick(50), p95: pick(95), p99: pick(99) },
      answerLatencyHist: LatencyHistogram.from(samples).counts,
    };
  }

  /** ONLINE frame: live local users first, then the other nodes' samples; deduped and capped. */
  function onlineFrame(): string {
    const names = new Set(users.usernames(ONLINE_SAMPLE));
    for (const name of otherNodesUsers) {
      if (names.size >= ONLINE_SAMPLE) break;
      names.add(name);
    }
    return frame("ONLINE", { count: otherNodesOnline + users.size, users: [...names] });
  }

  // ---------- per-user serial queue ----------
  // Connect, messages and disconnect of one user run in order on this node,
  // so e.g. a LEAVE can't overtake the RESUME of a quick reconnect.
  const chains = new Map<string, Promise<void>>();
  function serial(userId: string, label: string, fn: () => Promise<void>): Promise<void> {
    const prev = chains.get(userId) ?? Promise.resolve();
    const next = prev.then(fn).catch((err) => console.error(`[gateway] ${label} failed for ${userId}:`, err));
    chains.set(userId, next);
    next.then(() => {
      if (chains.get(userId) === next) chains.delete(userId);
    });
    return next;
  }

  async function publishToGame(gameId: string, msg: GameServerMessage): Promise<boolean> {
    const owner = router.lookup(gameId);
    if (!owner) return false;
    await redis.publish(rtChannels.gameServer(owner), message<GameServerMessage>(msg.t, msg.d));
    return true;
  }

  // ---------- connect ----------

  async function onOpen(user: ConnectedUser): Promise<void> {
    const { userId, ws } = user;
    const res = await redis
      .multi()
      .set(rtKeys.presence(userId), nodeId, "EX", rtTtl.presence, "GET")
      .get(rtKeys.userState(userId))
      .exec();
    const prevNode = res?.[0]?.[1] as string | null;
    const state = res?.[1]?.[1] as string | null;

    // Same user still connected on another gateway: newest socket wins there too.
    if (prevNode && prevNode !== nodeId) {
      await redis.publish(rtChannels.gateway(prevNode), message<GatewayMessage>("KICK", { uid: userId }));
    }

    send(ws, onlineFrame());
    if (users.get(userId)?.ws !== ws) return; // already replaced

    const gid = gameIdFromState(state);
    if (gid) {
      user.gid = gid;
      if (!(await publishToGame(gid, { t: "RESUME", d: { uid: userId, gid } }))) {
        send(ws, frame("ERROR", { code: "NO_GAME_SERVER", gid }));
      }
    } else if (state === "searching") {
      send(ws, frame("MM_SEARCHING", {}));
    }
  }

  // ---------- messages ----------

  async function onMessage(user: ConnectedUser, msg: ClientMessage): Promise<void> {
    const { userId, ws } = user;
    switch (msg.t) {
      case "MM_SEARCH": {
        const rating = await getRating(userId);
        const result = await rtScripts.searchJoin(redis, { userId, username: user.username, rating });
        if (result === "JOINED") send(ws, frame("MM_SEARCHING", {}));
        else send(ws, frame("ERROR", { code: result }));
        return;
      }
      case "MM_CANCEL": {
        // 0 means not searching (any more): the match may already be on its way.
        if (await rtScripts.searchCancel(redis, userId)) send(ws, frame("MM_CANCELLED", {}));
        return;
      }
      case "ANSWER": {
        const { gid, qid, answer } = msg.d;
        if (user.gid !== gid) {
          send(ws, frame("ERROR", { code: "NOT_IN_GAME", gid }));
          return;
        }
        const sent = await publishToGame(gid, {
          t: "ANSWER",
          d: { uid: userId, gid, qid, answer, rxTs: Date.now() },
        });
        if (!sent) send(ws, frame("ERROR", { code: "NO_GAME_SERVER", gid }));
        return;
      }
      case "PING": {
        await rtScripts.setIfFreeOrEquals(redis, rtKeys.presence(userId), nodeId, rtTtl.presence);
        send(ws, frame("PONG", { ts: Date.now() }));
        return;
      }
    }
  }

  function onRawMessage(user: ConnectedUser, data: RawData, isBinary: boolean) {
    msgsIn.add();
    const buf = toBuffer(data);
    if (buf.byteLength > MAX_FRAME_BYTES) return; // drop
    if (!user.bucket?.take()) return; // over the rate limit: drop
    const msg = isBinary ? null : parseMessage(clientMessageSchema, buf.toString("utf8"));
    if (!msg) {
      send(user.ws, frame("ERROR", { code: "BAD_FRAME" }));
      return;
    }
    serial(user.userId, msg.t, () =>
      onMessage(user, msg).catch((err) => {
        // Tell the client instead of leaving it waiting (e.g. a search that never starts).
        send(user.ws, frame("ERROR", { code: "INTERNAL" }));
        throw err;
      }),
    );
  }

  // ---------- disconnect ----------

  async function onClose(user: ConnectedUser): Promise<void> {
    const { userId, ws } = user;
    const wasCurrent = users.remove(userId, ws);
    console.log(`[gateway] ${user.username} disconnected (${users.size} online here)`);
    if (!wasCurrent) return; // replaced by a newer socket on this node

    // -1: the user is now connected through another gateway; leave their state alone.
    if ((await rtScripts.delIfEquals(redis, rtKeys.presence(userId), nodeId)) === -1) return;

    const state = await redis.get(rtKeys.userState(userId));
    if (state === "searching") {
      await rtScripts.searchCancel(redis, userId);
      return;
    }
    const gid = gameIdFromState(state);
    if (gid) await publishToGame(gid, { t: "LEAVE", d: { uid: userId, gid } });
  }

  // ---------- frames from game servers / other gateways ----------

  function onBusMessage(raw: string) {
    const msg = parseMessage(gatewayMessageSchema, raw);
    if (!msg) {
      console.warn("[gateway] dropped invalid bus message");
      return;
    }
    if (msg.t === "KICK") {
      users.get(msg.d.uid)?.ws.close(4000, "connected from another session");
      return;
    }

    const { to, frame: data, rxTs } = msg.d;
    // Peek at the frame to remember which game each user is in.
    let peek: { t?: string; d?: { gid?: string } } = {};
    if (data.startsWith('{"t":"MATCH_FOUND"') || data.startsWith('{"t":"GAME_END"')) {
      try {
        peek = JSON.parse(data);
      } catch {}
    }
    let delivered = false;
    for (const uid of to) {
      const user = users.get(uid);
      if (!user) continue;
      delivered = true;
      if (peek.t === "MATCH_FOUND") user.gid = peek.d?.gid;
      else if (peek.t === "GAME_END" && user.gid === peek.d?.gid) user.gid = undefined;
      send(user.ws, data);
    }
    // An answer reply: the time since this system first saw the answer. rxTs was stamped by
    // a gateway (usually this one; all gateways share one clock source in production).
    if (rxTs !== undefined && delivered) answerLatency.record(Math.max(0, Date.now() - rxTs));
  }

  // ---------- http / ws ----------

  const server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", nodeId, connections: users.size }));
      return;
    }
    res.writeHead(426, { "Content-Type": "text/plain" }).end("websocket upgrade required");
  });

  // Authenticate before completing the handshake, so bad tokens never get a socket.
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const user = authenticate(req);
    if (!user) return reject(socket, 401, "Unauthorized");
    wss.handleUpgrade(req, socket, head, (ws) => {
      onConnection({ ...user, ws, GATEWAY_NODE_ID: nodeId, bucket: new TokenBucket(RATE_PER_SEC, RATE_BURST) });
    });
  });

  function onConnection(user: ConnectedUser) {
    const { ws, userId } = user;
    users.add(user);
    alive.add(ws);
    console.log(`[gateway] ${user.username} connected (${users.size} online here)`);

    ws.on("pong", () => {
      alive.add(ws);
      if (users.get(userId)?.ws !== ws) return;
      rtScripts
        .setIfFreeOrEquals(redis, rtKeys.presence(userId), nodeId, rtTtl.presence)
        .catch((err) => console.error("[gateway] presence refresh failed:", err.message));
    });
    ws.on("message", (data, isBinary) => onRawMessage(user, data, isBinary));
    ws.on("error", (err) => console.error(`[gateway] socket error for ${user.username}:`, err.message));
    ws.on("close", () => {
      serial(userId, "disconnect", () => onClose(user));
    });

    send(ws, frame("CONNECTED", { username: user.username, nodeId }));
    serial(userId, "connect", () => onOpen(user));
  }

  // Drop sockets that stopped answering pings (half-open TCP connections).
  const pinger = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, pingIntervalMs);

  /**
   * Online count (and username sample) = the other gateways' heartbeat records + ours, live.
   * A crashed gateway drops out when its node key expires (≤ 15 s), so the count
   * can't drift the way an INCR/DECR counter does.
   */
  async function broadcastOnline() {
    const records = await nodeRecords(redis, gatewayKeys.nodes(), gatewayKeys.node, [nodeId]);
    let count = 0;
    const names: string[] = [];
    for (const r of records) {
      const n = Number(r.connections);
      if (Number.isFinite(n)) count += n;
      if (Array.isArray(r.users)) for (const u of r.users) if (typeof u === "string") names.push(u);
    }
    otherNodesOnline = count;
    otherNodesUsers = names;
    const data = onlineFrame();
    for (const user of users.all()) send(user.ws, data);
  }

  /** Subscribe to `gw:{nodeId}`, watch the game-server ring, start the online-count timer. */
  async function start(): Promise<void> {
    subscriber = redis.duplicate();
    subscriber.on("error", (err) => console.error("[gateway] subscriber:", err.message));
    subscriber.on("message", (_channel: string, raw: string) => onBusMessage(raw));
    await subscriber.subscribe(rtChannels.gateway(nodeId));
    await router.start?.();
    await broadcastOnline();
    onlineTimer = setInterval(() => {
      broadcastOnline().catch((err) => console.error("[gateway] online count failed:", err.message));
    }, onlineIntervalMs);
  }

  async function close(): Promise<void> {
    clearInterval(pinger);
    if (onlineTimer) clearInterval(onlineTimer);
    router.stop?.();
    subscriber?.disconnect();
    subscriber = null;

    for (const ws of wss.clients) ws.close(1001, "server shutting down");
    for (let i = 0; i < 40 && wss.clients.size > 0; i++) await Bun.sleep(50);
    for (const ws of wss.clients) ws.terminate();
    await Promise.allSettled([...chains.values()]); // let disconnects clean up redis

    await new Promise<void>((resolve) => wss.close(() => resolve()));
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    // Under Bun, close() may never call back after server-initiated ws closes, though
    // the port is already released; don't hang shutdown on it.
    await Promise.race([closed, Bun.sleep(1_000)]);
  }

  return { server, wss, users, start, close, broadcastOnline, metrics };
}
