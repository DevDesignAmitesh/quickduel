import { prisma } from "@repo/db";

export const gameRepo = {
  countOutcomes: (userId: string) =>
    prisma.gamePlayer.groupBy({
      by: ["outcome"],
      where: { userId },
      _count: { _all: true },
    }),

  /** The user's latest games, newest first, with the other players' results. */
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
