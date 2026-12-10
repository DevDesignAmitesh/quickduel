import { rtChannels, rtKeys } from "@repo/redis";
import { message, type GatewayMessage } from "@repo/validators";
import type { Redis } from "ioredis";

export type Outgoing = { to: string[]; frame: string };

/**
 * Sends frames to players through whichever gateway holds them (spec 13 §3.2):
 * `presence:{uid}` -> gateway id -> PUBLISH `gw:{id}`. Offline players are skipped;
 * they get a fresh snapshot when they reconnect. All publishes (and an optional
 * snapshot write) go in one pipeline, in order.
 */
export async function flush(
  redis: Redis,
  out: Outgoing[],
  snapshot?: { key: string; value: string; ttlSeconds: number },
): Promise<void> {
  const uids = [...new Set(out.flatMap((o) => o.to))];
  const gateways = uids.length ? await redis.mget(uids.map(rtKeys.presence)) : [];
  const gatewayOf = new Map(uids.map((uid, i) => [uid, gateways[i] ?? null]));

  const pipe = redis.pipeline();
  for (const { to, frame } of out) {
    const byGateway = new Map<string, string[]>();
    for (const uid of to) {
      const gw = gatewayOf.get(uid);
      if (!gw) continue;
      byGateway.set(gw, [...(byGateway.get(gw) ?? []), uid]);
    }
    for (const [gw, recipients] of byGateway) {
      pipe.publish(rtChannels.gateway(gw), message<GatewayMessage>("DELIVER", { to: recipients, frame }));
    }
  }
  if (snapshot) pipe.set(snapshot.key, snapshot.value, "EX", snapshot.ttlSeconds);
  if (pipe.length > 0) await pipe.exec();
}
