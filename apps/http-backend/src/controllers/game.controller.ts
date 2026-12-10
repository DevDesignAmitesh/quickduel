import type { Request, Response } from "express";
import { sendSuccess } from "../lib/response.ts";
import { parse, schemas } from "../lib/validate.ts";
import { gameService } from "../services/game.service.ts";

export const gameController = {
  async get(req: Request, res: Response) {
    const { id } = parse(schemas.games.idParam, req.params);
    const game = await gameService.get(id);
    sendSuccess(res, "game fetched", { game });
  },
};
