import { prisma } from "@repo/db";

export const ratingRepo = {
  findByUser: (userId: string) =>
    prisma.userRating.findMany({
      where: { userId },
      select: {
        rating: true,
        gamesPlayed: true,
        gameMode: { select: { name: true, category: true } },
      },
    }),
};
