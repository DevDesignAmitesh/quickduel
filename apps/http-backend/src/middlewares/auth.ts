/// <reference path="../types/express.d.ts" />
import type { NextFunction, Request, Response } from "express";
import { verifyToken } from "../lib/jwt.ts";
import { sendError } from "../lib/response.ts";

export function auth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
  const payload = token ? verifyToken(token) : null;

  if (!payload) {
    sendError(res, 401, "invalid or missing token");
    return;
  }

  req.user = payload;
  next();
}

/** Use after `auth`: the user id it set. */
export function currentUserId(req: Request): string {
  return req.user!.userId;
}
