import type { Request, Response } from "express";
import { sendSuccess } from "../lib/response.ts";
import { metaService } from "../services/meta.service.ts";

export const metaController = {
  async gameModes(_req: Request, res: Response) {
    sendSuccess(res, "game modes fetched", { gameModes: await metaService.gameModes() });
  },
};
