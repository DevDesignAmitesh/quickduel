import type { WebSocket } from "ws";

export type ConnectedUser = {
  userId: string;
  username: string;
  ws: WebSocket;
  GATEWAY_NODE_ID: string;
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

  /** Removes the user only if `ws` is still their current connection. */
  remove(userId: string, ws: WebSocket): void {
    if (this.users.get(userId)?.ws === ws) this.users.delete(userId);
  }

  get(userId: string): ConnectedUser | undefined {
    return this.users.get(userId);
  }

  get size(): number {
    return this.users.size;
  }

  all(): IterableIterator<ConnectedUser> {
    return this.users.values();
  }
}
