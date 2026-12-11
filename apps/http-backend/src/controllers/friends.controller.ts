import type { Request, Response } from "express";
import { sendCreated, sendSuccess } from "../lib/response.ts";
import { parse, schemas } from "../lib/validate.ts";
import { currentUserId } from "../middlewares/auth.ts";
import { friendsService } from "../services/friends.service.ts";

export const friendsController = {
  async list(req: Request, res: Response) {
    sendSuccess(res, "friends found", await friendsService.list(currentUserId(req)));
  },

  async sendRequest(req: Request, res: Response) {
    const { sendTo } = parse(schemas.friends.sendRequest, req.body);
    await friendsService.sendRequest(currentUserId(req), sendTo);
    // sendTo lets the client notify the receiver over websocket.
    sendCreated(res, "request sent successfully", { sendTo });
  },

  async respondToRequest(req: Request, res: Response) {
    const input = parse(schemas.friends.respondToRequest, req.body);
    await friendsService.respondToRequest(currentUserId(req), input);
    sendSuccess(res, `friend request ${input.status.toLowerCase()}`);
  },

  async search(req: Request, res: Response) {
    const { q } = parse(schemas.friends.search, req.query);
    const users = await friendsService.search(currentUserId(req), q);
    sendSuccess(res, "users found", { users });
  },
};
