import { Router } from "express";
import { gameController } from "../controllers/game.controller.ts";
import { auth } from "../middlewares/auth.ts";

export const gameHandler = Router();

gameHandler.use(auth);
gameHandler.get("/:id", gameController.get);
