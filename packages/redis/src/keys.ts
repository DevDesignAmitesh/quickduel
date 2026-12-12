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

/** Game server node registry (same shape as the gateway's, faster heartbeat). */
export const gameServerKeys = {
  nodes: () => "gameserver:nodes",
  node: (nodeId: string) => `gameserver:node:${nodeId}`,
  /** SET of the room ids a game server owns (spec 18), so survivors find a dead node's rooms */
  rooms: (nodeId: string) => `gameserver:${nodeId}:rooms`,
};

export const gameServerTtl = {
  node: 3,
  heartbeat: 1,
};

/** Real-time state shared by the gateway, matchmaker and game server (spec 13). */
export const rtKeys = {
  /** gateway NODE_ID the user is connected to */
  presence: (userId: string) => `presence:${userId}`,
  /** `searching` | `playing:{gid}`; missing = idle */
  userState: (userId: string) => `user:${userId}:state`,
  /** username, written on search so the matchmaker can name opponents without a DB query */
  userName: (userId: string) => `user:${userId}:name`,
  /** ZSET uid -> rating */
  pool: () => "users:pool",
  /** ZSET uid -> joinedAt (ms) */
  joined: () => "users:joined",
  matchmakerLock: () => "lock:matchmaker",
  /** JSON snapshot of a live / just-ended room */
  room: (gameId: string) => `room:${gameId}`,
  /** `{nodeId}:{epoch}` of the game server that owns the room now; expires unless renewed */
  roomLease: (gameId: string) => `room:${gameId}:lease`,
  /** highest epoch ever granted for the room (the write fence); outlives the lease */
  roomEpoch: (gameId: string) => `room:${gameId}:epoch`,
};

/** Pub/sub channels: each gateway / game server subscribes to its own. */
export const rtChannels = {
  gateway: (nodeId: string) => `gw:${nodeId}`,
  gameServer: (nodeId: string) => `gs:${nodeId}`,
};

/** Seconds unless the name says ms. */
export const rtTtl = {
  presence: 30,
  searching: 90,
  playing: 120,
  /** how often a game server re-arms `playing` for players of rooms still running */
  playingRefreshMs: 30_000,
  userName: 3600,
  roomAfterEnd: 600,
  matchmakerLockMs: 3000,
  /** room ownership lease (spec 18): how long it lives without renewal, and how often the owner renews */
  leaseMs: 5000,
  leaseRenewMs: 1500,
};

/** Per-node metrics snapshots: each service writes its own every 5 s; dead nodes expire. */
export const metricsKeys = {
  node: (nodeId: string) => `metrics:${nodeId}`,
  /** SET of node ids that reported; ids whose snapshot expired are pruned by readers */
  nodes: () => "metrics:nodes",
};

export const metricsTtl = {
  /** seconds a snapshot lives without being rewritten */
  snapshot: 15,
  intervalMs: 5_000,
};
