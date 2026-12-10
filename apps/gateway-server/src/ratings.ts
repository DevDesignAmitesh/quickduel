import { prisma } from "@repo/db";

export const DEFAULT_RATING = 1000;

/** The user's SPRINT_DUEL rating (1000 until their first rated game). */
export async function getSprintRating(userId: string): Promise<number> {
  const row = await prisma.userRating.findFirst({
    where: { userId, gameMode: { name: "SPRINT_DUEL" } },
    select: { rating: true },
  });
  return row?.rating ?? DEFAULT_RATING;
}
