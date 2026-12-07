import { prisma } from "@repo/db";

export const gameModeRepo = {
  findAll: () =>
    prisma.gameMode.findMany({
      select: { id: true, name: true, category: true, players: true, durationS: true },
    }),
};
