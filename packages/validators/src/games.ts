import { z } from "zod";

export const gameIdParamSchema = z.object({
  id: z.uuid("invalid game id"),
});
export type GameIdParam = z.infer<typeof gameIdParamSchema>;
