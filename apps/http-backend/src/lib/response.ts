import type { Response } from "express";

/**
 * Every API response has the same shape:
 *   success: { success: true,  message, data }
 *   error:   { success: false, message }
 */
export type ApiResponse<T = unknown> =
  | { success: true; message: string; data: T | null }
  | { success: false; message: string };

export function sendSuccess<T>(res: Response, message: string, data: T | null = null, status = 200) {
  const body: ApiResponse<T> = { success: true, message, data };
  return res.status(status).json(body);
}

export const sendCreated = <T>(res: Response, message: string, data: T | null = null) =>
  sendSuccess(res, message, data, 201);

export function sendError(res: Response, status: number, message: string) {
  const body: ApiResponse = { success: false, message };
  return res.status(status).json(body);
}
