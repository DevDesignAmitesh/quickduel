import type { Request, Response } from "express";
import { sendSuccess } from "../lib/response.ts";
import { parse, schemas } from "../lib/validate.ts";
import { currentUserId } from "../middlewares/auth.ts";
import { profileService } from "../services/profile.service.ts";

export const profileController = {
  async whoami(req: Request, res: Response) {
    const user = await profileService.whoami(currentUserId(req));
    sendSuccess(res, "authenticated", { user });
  },

  async getProfile(req: Request, res: Response) {
    const { username } = parse(schemas.profile.usernameParam, req.params);
    const profile = await profileService.getProfile(currentUserId(req), username);
    sendSuccess(res, "profile fetched", { profile });
  },

  async getGames(req: Request, res: Response) {
    const { username } = parse(schemas.profile.usernameParam, req.params);
    const query = parse(schemas.profile.gamesQuery, req.query);
    const page = await profileService.getGames(username, query);
    sendSuccess(res, "games fetched", page);
  },
};
