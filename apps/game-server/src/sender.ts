import { leaseScripts, rtChannels, rtKeys } from "@repo/redis";
import { message, type GatewayMessage } from "@repo/validators";
import type { Redis } from "ioredis";

/** `rxTs`: on an answer reply, when the gateway received the answer (for its latency metric). */
export type Outgoing = { to: string[]; frame: string; rxTs?: number };

export type Snapshot = { key: string; value: string; ttlSeconds: number };

/** Room id + the epoch this node holds it at (spec 18). */
export type Fence = { gid: string; epoch: number };

/**
 * Sends frames to players through whichever gateway holds them (spec 13 §3.2):
 * `presence:{uid}` -> gateway id -> PUBLISH `gw:{id}`. Offline players are skipped;
 * they get a fresh snapshot when they reconnect.
 *
 * With a `fence` (spec 18) the snapshot write and every publish run in one Lua script
 * that first checks no newer owner exists; if one does, nothing is written or sent and
 * this returns false. Without a fence, everything goes in one pipeline, in order.
 */
export async function flush(redis: Redis, out: Outgoing[], snapshot?: Snapshot, fence?: Fence): Promise<boolean> {
  const publishes = await toPublishes(redis, out);

  if (fence) {
    return leaseScripts.fencedFlush(redis, {
      gid: fence.gid,
      epoch: fence.epoch,
      ...(snapshot ? { snapshot: { value: snapshot.value, ttlSeconds: snapshot.ttlSeconds } } : {}),
      publishes,
    });
  }

  const pipe = redis.pipeline();
  for (const [channel, payload] of publishes) pipe.publish(channel, payload);
  if (snapshot) pipe.set(snapshot.key, snapshot.value, "EX", snapshot.ttlSeconds);
  if (pipe.length > 0) await pipe.exec();
  return true;
}

/** One DELIVER per (frame, gateway), in the order of `out`. */
async function toPublishes(redis: Redis, out: Outgoing[]): Promise<[string, string][]> {
  const uids = [...new Set(out.flatMap((o) => o.to))];
  const gateways = uids.length ? await redis.mget(uids.map(rtKeys.presence)) : [];
  const gatewayOf = new Map(uids.map((uid, i) => [uid, gateways[i] ?? null]));

  const publishes: [string, string][] = [];
  for (const { to, frame, rxTs } of out) {
    const byGateway = new Map<string, string[]>();
    for (const uid of to) {
      const gw = gatewayOf.get(uid);
      if (!gw) continue;
      byGateway.set(gw, [...(byGateway.get(gw) ?? []), uid]);
    }
    for (const [gw, recipients] of byGateway) {
      publishes.push([rtChannels.gateway(gw), message<GatewayMessage>("DELIVER", { to: recipients, frame, ...(rxTs === undefined ? {} : { rxTs }) })]);
    }
  }
  return publishes;
}
