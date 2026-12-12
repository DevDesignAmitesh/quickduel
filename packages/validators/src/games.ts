import { z } from "zod";

export const gameIdParamSchema = z.object({
  id: z.uuid("invalid game id"),
});
export type GameIdParam = z.infer<typeof gameIdParamSchema>;

// ---------- game history (keyset pagination) ----------

export const GAME_HISTORY_DEFAULT_LIMIT = 20;
export const GAME_HISTORY_MAX_LIMIT = 50;

// Available in browsers and in Bun; this package compiles without DOM or Node typings.
declare function btoa(data: string): string;
declare function atob(data: string): string;

/** Where the previous page stopped: the last item's endedAt + gameId. */
export type GameHistoryCursor = { endedAt: Date; gameId: string };

const cursorBodySchema = z.object({ e: z.iso.datetime(), g: z.uuid() });

/** Opaque to the client: base64url of `{"e": endedAt ISO, "g": gameId}`. */
export function encodeHistoryCursor(c: GameHistoryCursor): string {
  // ASCII-only JSON, so btoa is safe; base64url so it needs no escaping in a query string.
  const b64 = btoa(JSON.stringify({ e: c.endedAt.toISOString(), g: c.gameId }));
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeHistoryCursor(raw: string): GameHistoryCursor | null {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
    const b64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const parsed = cursorBodySchema.safeParse(JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4))));
    return parsed.success ? { endedAt: new Date(parsed.data.e), gameId: parsed.data.g } : null;
  } catch {
    return null;
  }
}

/**
 * `?cursor=&limit=`. A limit over 50 is rejected (400), not clamped, so a client asking
 * for more than it can get finds out instead of silently receiving less.
 */
export const gameHistoryQuerySchema = z.object({
  cursor: z
    .string()
    .max(200)
    .optional()
    .transform((raw, ctx) => {
      if (raw === undefined || raw === "") return undefined;
      const cursor = decodeHistoryCursor(raw);
      if (!cursor) {
        ctx.addIssue({ code: "custom", message: "invalid cursor" });
        return z.NEVER;
      }
      return cursor;
    }),
  limit: z.coerce
    .number()
    .int("limit must be a whole number")
    .min(1, "limit must be at least 1")
    .max(GAME_HISTORY_MAX_LIMIT, `limit must be at most ${GAME_HISTORY_MAX_LIMIT}`)
    .default(GAME_HISTORY_DEFAULT_LIMIT),
});
export type GameHistoryQuery = z.infer<typeof gameHistoryQuerySchema>;
