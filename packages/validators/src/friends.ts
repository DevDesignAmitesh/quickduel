import { z } from "zod";

export const sendFriendRequestSchema = z.object({
  sendTo: z.uuid(),
});
export type SendFriendRequestInput = z.infer<typeof sendFriendRequestSchema>;

export const respondFriendRequestSchema = z.object({
  sentBy: z.uuid(),
  status: z.enum(["ACCEPTED", "REJECTED"]),
});
export type RespondFriendRequestInput = z.infer<typeof respondFriendRequestSchema>;

export const searchUsersSchema = z.object({
  q: z.string().trim().min(1).max(32),
});
export type SearchUsersInput = z.infer<typeof searchUsersSchema>;

export const usernameParamSchema = z.object({
  username: z.string().trim().min(1).max(32),
});
