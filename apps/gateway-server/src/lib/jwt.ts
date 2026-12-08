import jwt from "jsonwebtoken";
import { env } from "./env.ts";

export type TokenPayload = { userId: string };

/** Returns the payload, or null if the token is invalid or expired. */
export function verifyToken(token: string): TokenPayload | null {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);
    if (typeof decoded === "object" && typeof decoded.userId === "string") {
      return { userId: decoded.userId };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Reads the token from a connection URL: `ws://host:8080?token=bearer <jwt>`.
 * The "bearer " prefix is case-insensitive (the space may arrive as %20 or +).
 */
export function tokenFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  const raw = new URL(url, "ws://localhost").searchParams.get("token")?.trim();
  if (!raw) return null;
  const match = /^bearer\s+(\S+)$/i.exec(raw);
  return match?.[1] ?? null;
}
