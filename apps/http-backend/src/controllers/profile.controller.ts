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

  async myProfile(req: Request, res: Response) {
    const userId = currentUserId(req);
    const profile = await profileService.getProfile(userId, { userId });
    sendSuccess(res, "profile fetched", { profile });
  },

  async userProfile(req: Request, res: Response) {
    const { username } = parse(schemas.profile.usernameParam, req.params);
    const profile = await profileService.getProfile(currentUserId(req), { username });
    sendSuccess(res, "profile fetched", { profile });
  },
};
