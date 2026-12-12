import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { sendError } from "../lib/response.ts";

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * `Authorization: Bearer <ADMIN_TOKEN>`. Read per request, so the token can be set without
 * restarting tests. With no ADMIN_TOKEN configured the admin routes don't exist (404).
 */
export function adminAuth(req: Request, res: Response, next: NextFunction) {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected) {
    sendError(res, 404, "not found");
    return;
  }
  const header = req.headers.authorization;
  const given = header?.startsWith("Bearer ") ? header.slice(7) : "";
  // Compare fixed-length digests in constant time: no early exit that leaks how much matched.
  if (!given || !timingSafeEqual(digest(given), digest(expected))) {
    sendError(res, 401, "invalid or missing admin token");
    return;
  }
  next();
}
