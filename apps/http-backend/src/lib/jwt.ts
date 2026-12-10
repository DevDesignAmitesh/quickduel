import jwt from "jsonwebtoken";
import { env } from "./env.ts";

export type TokenPayload = { userId: string };

/** `username` rides in the token so the websocket gateway can connect without a DB query. */
export function generateToken(payload: TokenPayload & { username?: string }): string {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN });
}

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
