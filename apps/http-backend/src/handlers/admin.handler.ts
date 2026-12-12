import { Router } from "express";
import { adminController } from "../controllers/admin.controller.ts";
import { adminAuth } from "../middlewares/admin.ts";

/** Operator-only: `Authorization: Bearer <ADMIN_TOKEN>`. */
export const adminHandler = Router();

adminHandler.use(adminAuth);
adminHandler.get("/metrics", adminController.metrics);
