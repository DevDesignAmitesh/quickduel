import { prisma, type FollowStatus } from "@repo/db";

export const followRepo = {
  /** A request in either direction between the two users. */
  findBetween: (a: string, b: string) =>
    prisma.follow.findFirst({
      where: {
        OR: [
          { senderId: a, receiverId: b },
          { senderId: b, receiverId: a },
        ],
      },
    }),

  findPending: (senderId: string, receiverId: string) =>
    prisma.follow.findFirst({ where: { senderId, receiverId, status: "PENDING" } }),

  create: (senderId: string, receiverId: string) =>
    prisma.follow.create({ data: { senderId, receiverId, status: "PENDING" } }),

  updateStatus: (senderId: string, receiverId: string, status: FollowStatus) =>
    prisma.follow.update({
      where: { senderId_receiverId: { senderId, receiverId } },
      data: { status },
    }),

  countFriends: (userId: string) =>
    prisma.follow.count({
      where: { status: "ACCEPTED", OR: [{ senderId: userId }, { receiverId: userId }] },
    }),
};
