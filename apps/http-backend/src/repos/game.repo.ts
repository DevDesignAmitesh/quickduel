import { prisma } from "@repo/db";

export const gameRepo = {
  countOutcomes: (userId: string) =>
    prisma.gamePlayer.groupBy({
      by: ["outcome"],
      where: { userId },
      _count: { _all: true },
    }),

  /** The user's latest games, newest first, with the opponent's result (1v1). */
  findRecentForUser: (userId: string, take: number) =>
    prisma.gamePlayer.findMany({
      where: { userId },
      orderBy: { endedAt: "desc" },
      take,
      select: {
        correct: true,
        wrong: true,
        ratingBefore: true,
        ratingAfter: true,
        outcome: true,
        endedAt: true,
        game: {
          select: {
            id: true,
            gameMode: { select: { name: true, category: true } },
            players: {
              where: { userId: { not: userId } },
              take: 1,
              select: {
                correct: true,
                wrong: true,
                ratingBefore: true,
                ratingAfter: true,
                outcome: true,
                user: { select: { id: true, username: true } },
              },
            },
          },
        },
      },
    }),
};
