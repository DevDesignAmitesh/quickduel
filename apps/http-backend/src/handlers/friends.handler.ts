import { Router } from "express";
import { friendsController } from "../controllers/friends.controller.ts";
import { auth } from "../middlewares/auth.ts";

export const friendsHandler = Router();

friendsHandler.use(auth);
friendsHandler.get("/", friendsController.list);
friendsHandler.post("/requests", friendsController.sendRequest);
friendsHandler.patch("/requests", friendsController.respondToRequest);
friendsHandler.get("/search", friendsController.search);
