import { createServer, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { prisma } from "@repo/db";
import { WebSocketServer, type WebSocket } from "ws";
import { tokenFromUrl, verifyToken } from "./lib/jwt.ts";
import { UserManager, type ConnectedUser } from "./users.ts";

const PING_INTERVAL_MS = 30_000;

/** Verifies the `?token=bearer <jwt>` and loads the user; null if either fails. */
async function authenticate(req: IncomingMessage): Promise<{ userId: string; username: string } | null> {
  const token = tokenFromUrl(req.url);
  const payload = token ? verifyToken(token) : null;
  if (!payload) return null;

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: { id: true, username: true },
  });
  return user ? { userId: user.id, username: user.username } : null;
}

function reject(socket: Duplex, status: 401 | 500, message: string) {
  socket.end(
    `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`,
  );
}

/**
 * HTTP server that only accepts websocket upgrades carrying a valid JWT.
 * Authenticated sockets are stored in `users` as { username, ws, GATEWAY_NODE_ID }.
 */
export function createGatewayServer(nodeId: string) {
  const users = new UserManager();
  const wss = new WebSocketServer({ noServer: true });
  const alive = new WeakSet<WebSocket>();

  const server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", nodeId, connections: users.size }));
      return;
    }
    res.writeHead(426, { "Content-Type": "text/plain" }).end("websocket upgrade required");
  });

  // Authenticate before completing the handshake, so bad tokens never get a socket.
  server.on("upgrade", async (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    let user: Awaited<ReturnType<typeof authenticate>>;
    try {
      user = await authenticate(req);
    } catch (err) {
      console.error("[gateway] auth lookup failed:", err);
      return reject(socket, 500, "Internal Server Error");
    }
    if (!user) return reject(socket, 401, "Unauthorized");
    if (socket.destroyed) return; // client left while we were looking them up

    wss.handleUpgrade(req, socket, head, (ws) => {
      onConnection({ ...user, ws, GATEWAY_NODE_ID: nodeId });
    });
  });

  function onConnection(user: ConnectedUser) {
    const { ws, userId } = user;
    users.add(user);
    alive.add(ws);
    console.log(`[gateway] ${user.username} connected (${users.size} online)`);

    ws.on("pong", () => alive.add(ws));
    ws.on("error", (err) => console.error(`[gateway] socket error for ${user.username}:`, err.message));
    ws.on("close", () => {
      users.remove(userId, ws);
      console.log(`[gateway] ${user.username} disconnected (${users.size} online)`);
    });

    ws.send(
      JSON.stringify({
        type: "connected",
        data: { username: user.username, nodeId: user.GATEWAY_NODE_ID },
      }),
    );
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
  }, PING_INTERVAL_MS);

  async function close(): Promise<void> {
    clearInterval(pinger);
    for (const ws of wss.clients) ws.close(1001, "server shutting down");
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  return { server, wss, users, close };
}
