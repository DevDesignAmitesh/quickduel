import { prisma } from "@repo/db";

const publicUser = { id: true, username: true, email: true, createdAt: true } as const;

export const userRepo = {
  findByEmail: (email: string) => prisma.user.findUnique({ where: { email } }),

  findPublicById: (id: string) => prisma.user.findUnique({ where: { id }, select: publicUser }),

  findIdByUsername: (username: string) =>
    prisma.user.findUnique({ where: { username }, select: { id: true } }),

  existsById: async (id: string) => (await prisma.user.count({ where: { id } })) > 0,

  usernameTaken: async (username: string) => (await prisma.user.count({ where: { username } })) > 0,

  create: (data: { email: string; username: string; passwordHash: string }) =>
    prisma.user.create({ data, select: publicUser }),

  searchByUsername: (query: string, take: number) =>
    prisma.user.findMany({
      where: { username: { contains: query, mode: "insensitive" } },
      select: { id: true, username: true },
      orderBy: { username: "asc" },
      take,
    }),
};
