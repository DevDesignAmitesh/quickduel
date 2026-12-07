import { Router } from "express";
import { authHandler } from "./auth.handler.ts";
import { friendsHandler } from "./friends.handler.ts";
import { metaHandler } from "./meta.handler.ts";
import { profileHandler } from "./profile.handler.ts";

export const router = Router();

router.use("/auth", authHandler);
router.use("/friends", friendsHandler);
router.use("/profile", profileHandler);
router.use("/", metaHandler);
