import { Router } from "express";
import { authController } from "../controllers/auth.controller.ts";

export const authHandler = Router();

authHandler.post("/register", authController.register);
authHandler.post("/login", authController.login);
