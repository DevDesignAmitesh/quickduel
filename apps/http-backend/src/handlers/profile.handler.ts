import { Router } from "express";
import { profileController } from "../controllers/profile.controller.ts";
import { auth } from "../middlewares/auth.ts";

export const profileHandler = Router();

profileHandler.use(auth);
profileHandler.get("/whoami", profileController.whoami);
profileHandler.get("/:username", profileController.getProfile);
profileHandler.get("/:username/games", profileController.getGames);
