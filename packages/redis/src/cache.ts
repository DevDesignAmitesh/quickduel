import { RedisManager } from "./client.ts";

/**
 * Read-through JSON cache on the shared Redis connection. Use `CacheManager.getInstance()`.
 * Fails open: if Redis errors, reads miss and writes are skipped.
 */
export class CacheManager {
  private static instance: CacheManager | null = null;

  private constructor(private readonly redis = RedisManager.getInstance().client) {}

  static getInstance(): CacheManager {
    if (!CacheManager.instance) CacheManager.instance = new CacheManager();
    return CacheManager.instance;
  }

  async get<T>(key: string): Promise<T | null> {
    try {
      const raw = await this.redis.get(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    try {
      await this.redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
    } catch {
      // best-effort
    }
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      await this.redis.del(...keys);
    } catch {
      // entries expire via TTL anyway
    }
  }

  /** Return the cached value, or compute it, store it and return it. */
  async remember<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
    const hit = await this.get<T>(key);
    if (hit !== null) return hit;
    const value = await load();
    if (value !== null && value !== undefined) await this.set(key, value, ttlSeconds);
    return value;
  }
}
