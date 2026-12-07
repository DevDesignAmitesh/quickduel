import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../lib/http-error.ts";
import { sendError } from "../lib/response.ts";

export function notFound(_req: Request, res: Response) {
  sendError(res, 404, "route not found");
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    sendError(res, err.status, err.message);
    return;
  }
  // Malformed JSON body from express.json()
  if (err instanceof SyntaxError && "body" in err) {
    sendError(res, 400, "invalid JSON body");
    return;
  }
  console.error("[http] unhandled error", err);
  sendError(res, 500, "internal server error");
}
