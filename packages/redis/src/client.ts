import { Redis, type RedisOptions } from "ioredis";

/**
 * Process-wide Redis access. Use `RedisManager.getInstance()`.
 * - `client`: shared connection for commands (cache, publish)
 * - `createConnection()`: dedicated connections for subscribers and BullMQ
 *   (BullMQ needs its own with `maxRetriesPerRequest: null`)
 */
export class RedisManager {
  private static instance: RedisManager | null = null;

  readonly client: Redis;
  private readonly url: string;

  private constructor() {
    this.url = process.env.REDIS_URL ?? "redis://localhost:6379";
    // Commands sent while connecting are queued, but time out quickly if Redis
    // is down so callers can fall back to the database.
    this.client = this.createConnection({ maxRetriesPerRequest: 1, commandTimeout: 500 });
  }

  static getInstance(): RedisManager {
    if (!RedisManager.instance) RedisManager.instance = new RedisManager();
    return RedisManager.instance;
  }

  createConnection(options: RedisOptions = {}): Redis {
    const conn = new Redis(this.url, options);
    conn.on("error", (err) => console.error("[redis]", err.message));
    return conn;
  }

  async close(): Promise<void> {
    await this.client.quit();
    RedisManager.instance = null;
  }
}
