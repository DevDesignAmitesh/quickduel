import { Router } from "express";
import { metaController } from "../controllers/meta.controller.ts";

/** Public: no auth (used by the dashboard). */
export const metaHandler = Router();

metaHandler.get("/game-modes", metaController.gameModes);
