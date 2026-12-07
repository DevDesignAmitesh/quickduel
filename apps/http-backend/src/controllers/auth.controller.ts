import type { Request, Response } from "express";
import { sendCreated, sendSuccess } from "../lib/response.ts";
import { parse, schemas } from "../lib/validate.ts";
import { authService } from "../services/auth.service.ts";

export const authController = {
  async register(req: Request, res: Response) {
    await authService.register(parse(schemas.auth.register, req.body));
    sendCreated(res, "register successful");
  },

  async login(req: Request, res: Response) {
    const token = await authService.login(parse(schemas.auth.login, req.body));
    sendSuccess(res, "login successful", { token });
  },
};
