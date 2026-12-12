import { z } from "zod";

/**
 * Real-time protocol (spec 13). Every message is `{ t: "TYPE", d: { ... } }`.
 *   client  -> gateway       clientMessageSchema
 *   gateway / matchmaker -> game server (`gs:{id}`)   gameServerMessageSchema
 *   game server / gateway -> gateway (`gw:{id}`)      gatewayMessageSchema
 *   gateway -> client        ServerFrame (built by us, so typed, not parsed)
 */

const id = z.string().min(1).max(64);
const noData = z.object({}).optional();

// ---------- client -> gateway ----------

export const clientMessageSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("MM_SEARCH"), d: noData }),
  z.object({ t: z.literal("MM_CANCEL"), d: noData }),
  z.object({
    t: z.literal("ANSWER"),
    d: z.object({ gid: id, qid: id, answer: z.number().finite() }),
  }),
  z.object({ t: z.literal("PING"), d: noData }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

// ---------- -> game server (`gs:{NODE_ID}`) ----------

export const roomPlayerSchema = z.object({
  uid: id,
  rating: z.number().finite(),
  username: z.string().max(64).optional(),
});
export type RoomPlayer = z.infer<typeof roomPlayerSchema>;

/**
 * How many times one game server forwarded the message to another (spec 18): a server
 * that doesn't hold the room forwards it to the lease holder. Capped so it can't loop.
 * The gateway never sets it.
 */
export const MAX_FORWARD_HOPS = 2;
const hop = z.number().int().min(0).max(MAX_FORWARD_HOPS).optional();

export const gameServerMessageSchema = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("CREATE_ROOM"),
    d: z.object({
      gid: id,
      seed: z.number().int().nonnegative(),
      durationMs: z.number().int().positive(),
      players: z.array(roomPlayerSchema).length(2),
    }),
  }),
  z.object({
    t: z.literal("ANSWER"),
    d: z.object({ uid: id, gid: id, qid: id, answer: z.number().finite(), rxTs: z.number(), hop }),
  }),
  z.object({ t: z.literal("RESUME"), d: z.object({ uid: id, gid: id, hop }) }),
  z.object({ t: z.literal("LEAVE"), d: z.object({ uid: id, gid: id, hop }) }),
]);
export type GameServerMessage = z.infer<typeof gameServerMessageSchema>;

// ---------- -> gateway (`gw:{NODE_ID}`) ----------

export const gatewayMessageSchema = z.discriminatedUnion("t", [
  /** Forward `frame` (already-serialized ServerFrame) unchanged to each uid connected here. */
  z.object({
    t: z.literal("DELIVER"),
    d: z.object({
      to: z.array(id).min(1),
      frame: z.string(),
      /** on ANSWER_RESULT: when the gateway received the answer (echoed back for latency metrics) */
      rxTs: z.number().optional(),
    }),
  }),
  /** The user connected to another gateway: close their socket here. */
  z.object({ t: z.literal("KICK"), d: z.object({ uid: id }) }),
]);
export type GatewayMessage = z.infer<typeof gatewayMessageSchema>;

// ---------- server -> client ----------

export type ErrorCode =
  | "BAD_FRAME"
  | "ALREADY_SEARCHING"
  | "ALREADY_IN_GAME"
  | "NOT_IN_GAME"
  | "GAME_NOT_FOUND"
  | "NO_GAME_SERVER"
  | "TOO_FAST"
  | "GAME_ENDED"
  | "INTERNAL";

/** A question as the client sees it: no answer, no seed. */
export type ClientQuestion = {
  id: string;
  index: number;
  topOperand: number;
  bottomOperand: number;
  operator: "+" | "-" | "*" | "/";
};

export type PlayerState = { uid: string; correct: number; wrong: number; connected: boolean };

export type ServerFrame =
  | { t: "CONNECTED"; d: { username: string; nodeId: string } }
  | {
      t: "ONLINE";
      /** `users`: a sample of online usernames (at most ONLINE_SAMPLE), for the "online now" strip */
      d: { count: number; users: string[] };
    }
  | { t: "MM_SEARCHING"; d: Record<string, never> }
  | { t: "MM_CANCELLED"; d: Record<string, never> }
  | { t: "PONG"; d: { ts: number } }
  | { t: "ERROR"; d: { code: ErrorCode; message?: string; gid?: string } }
  | {
      t: "MATCH_FOUND";
      d: {
        gid: string;
        endAt: number;
        /** server clock when sent, so clients can correct for skew when counting down to endAt */
        now: number;
        durationMs: number;
        you: { uid: string; rating: number };
        opponent: { uid: string; username: string | null; rating: number };
      };
    }
  | { t: "QUESTION"; d: { gid: string; question: ClientQuestion } }
  | { t: "ANSWER_RESULT"; d: { gid: string; qid: string; ok: boolean } }
  | { t: "STATE"; d: { gid: string; endAt: number; players: PlayerState[] } }
  | {
      t: "GAME_END";
      d: {
        gid: string;
        outcome: "win" | "loss" | "draw";
        winnerId: string | null;
        scores: PlayerState[];
      };
    };

/** Max usernames sent in an ONLINE frame. */
export const ONLINE_SAMPLE = 30;

export type ServerFrameType = ServerFrame["t"];

/** Serializes a server frame: `frame("PONG", { ts: 1 })`. */
export function frame<T extends ServerFrameType>(t: T, d: Extract<ServerFrame, { t: T }>["d"]): string {
  return JSON.stringify({ t, d });
}

/** Serializes an internal (pub/sub) message. */
export function message<M extends { t: string; d: unknown }>(t: M["t"], d: Extract<M, { t: typeof t }>["d"]): string {
  return JSON.stringify({ t, d });
}

/** Parses JSON and validates it; null on any failure. */
export function parseMessage<S extends z.ZodType>(schema: S, raw: string): z.infer<S> | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = schema.safeParse(json);
  return result.success ? result.data : null;
}

// ---------- BullMQ `persist-game` job (game server -> worker) ----------

export const PERSIST_GAME_QUEUE = "persist-game";

export const persistGameJobSchema = z.object({
  gid: id,
  seed: z.number().int(),
  mode: z.literal("SPRINT_DUEL"),
  startedAt: z.number(),
  endedAt: z.number(),
  durationMs: z.number().int(),
  winnerId: id.nullable(),
  players: z.array(
    z.object({
      uid: id,
      username: z.string().nullable(),
      ratingBefore: z.number(),
      outcome: z.enum(["WIN", "LOSS", "DRAW"]),
      correct: z.number().int(),
      wrong: z.number().int(),
      totalAttempts: z.number().int(),
      sumAnswerMs: z.number(),
      fastestAnswerMs: z.number().nullable(),
      averageAnswerMs: z.number().nullable(),
    }),
  ),
});
export type PersistGameJob = z.infer<typeof persistGameJobSchema>;
