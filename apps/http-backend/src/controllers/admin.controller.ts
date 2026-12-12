import type { Request, Response } from "express";
import { sendSuccess } from "../lib/response.ts";
import { adminService } from "../services/admin.service.ts";

export const adminController = {
  async metrics(_req: Request, res: Response) {
    sendSuccess(res, "metrics", await adminService.metrics());
  },
};
