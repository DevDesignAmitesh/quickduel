import { Router } from "express";
import { profileController } from "../controllers/profile.controller.ts";
import { auth } from "../middlewares/auth.ts";

export const profileHandler = Router();

profileHandler.use(auth);
profileHandler.get("/whoami", profileController.whoami);
profileHandler.get("/", profileController.myProfile);
profileHandler.get("/:username", profileController.userProfile);
