/** Every cache key lives here so writers and invalidators agree on names. */
export const cacheKeys = {
  user: (userId: string) => `cache:user:${userId}`,
  profile: (userId: string) => `cache:profile:${userId}`,
  userSearch: (query: string) => `cache:user-search:${query.toLowerCase()}`,
  gameModes: () => "cache:game-modes",
};

/** TTLs in seconds. */
export const cacheTtl = {
  user: 300,
  profile: 300,
  userSearch: 60,
  gameModes: 3600, // changes only with a deploy/seed
};

/** Gateway node registry: which websocket gateway nodes are alive. */
export const gatewayKeys = {
  /** Set of every registered node id (may hold stale ids; check `node` for liveness). */
  nodes: () => "gateway:nodes",
  /** Per-node presence record; expires unless the node keeps sending heartbeats. */
  node: (nodeId: string) => `gateway:node:${nodeId}`,
};

/** Heartbeat timings in seconds. A node is considered dead once its key expires. */
export const gatewayTtl = {
  node: 15,
  heartbeat: 5,
};
