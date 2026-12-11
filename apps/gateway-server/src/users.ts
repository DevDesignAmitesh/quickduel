import type { WebSocket } from "ws";
import { TokenBucket } from "./lib/rate-limit.ts";

export type ConnectedUser = {
  userId: string;
  username: string;
  ws: WebSocket;
  GATEWAY_NODE_ID: string;
  /** game this user is in (set on MATCH_FOUND / reconnect, cleared on GAME_END) */
  gid?: string;
  /** per-socket rate limit */
  bucket?: TokenBucket;
};

/** In-memory registry of users connected to this gateway node, keyed by user id. */
export class UserManager {
  private readonly users = new Map<string, ConnectedUser>();

  /** Adds the user; an older connection of the same user is closed and replaced. */
  add(user: ConnectedUser): void {
    const existing = this.users.get(user.userId);
    if (existing && existing.ws !== user.ws) {
      existing.ws.close(4000, "connected from another session");
    }
    this.users.set(user.userId, user);
  }

  /** Removes the user only if `ws` is still their current connection; true if removed. */
  remove(userId: string, ws: WebSocket): boolean {
    if (this.users.get(userId)?.ws !== ws) return false;
    this.users.delete(userId);
    return true;
  }

  get(userId: string): ConnectedUser | undefined {
    return this.users.get(userId);
  }

  get size(): number {
    return this.users.size;
  }

  /** Up to `limit` usernames of users connected here. */
  usernames(limit: number): string[] {
    const out: string[] = [];
    for (const u of this.users.values()) {
      if (out.length >= limit) break;
      out.push(u.username);
    }
    return out;
  }

  all(): IterableIterator<ConnectedUser> {
    return this.users.values();
  }
}
