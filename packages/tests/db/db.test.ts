import { afterAll, describe, expect, test } from "bun:test";
import { prisma } from "@repo/db";

const domain = `db-${Date.now().toString(36)}.local`;
let n = 0;
const newUser = () => {
  const id = `dbu${Date.now().toString(36).slice(-4)}${++n}`;
  return prisma.user.create({ data: { email: `${id}@${domain}`, username: id, passwordHash: "x" } });
};

/** Resolves to the Prisma error code the query failed with (undefined if it succeeded). */
async function errorCode(query: () => PromiseLike<unknown>): Promise<string | undefined> {
  try {
    await query();
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
}

afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: { endsWith: domain } } });
});

describe("seed", () => {
  test("game modes exist with the right categories", async () => {
    // (orderBy on an enum column sorts by declaration order, not alphabetically)
    const modes = await prisma.gameMode.findMany();
    expect(modes.map((m) => [m.name, m.category, m.players]).sort()).toEqual([
      ["FASTEST_FINGERS_DUELS", "MATHS", 2],
      ["MIND_SNAP_DUELS", "MEMORY", 2],
      ["SPRINT_DUEL", "MATHS", 2],
    ]);
  });
});

describe("constraints", () => {
  test("username and email are unique", async () => {
    const u = await newUser();
    expect(await errorCode(() => prisma.user.create({ data: { email: `other${n}@${domain}`, username: u.username, passwordHash: "x" } }))).toBe("P2002");
    expect(await errorCode(() => prisma.user.create({ data: { email: u.email, username: `other${n}`, passwordHash: "x" } }))).toBe("P2002");
  });

  test("one follow row per (sender, receiver)", async () => {
    const [a, b] = await Promise.all([newUser(), newUser()]);
    await prisma.follow.create({ data: { senderId: a.id, receiverId: b.id } });
    expect(await errorCode(() => prisma.follow.create({ data: { senderId: a.id, receiverId: b.id } }))).toBe("P2002");
  });

  test("defaults: rating 1000, follow PENDING, game WAITING", async () => {
    const [a, b] = await Promise.all([newUser(), newUser()]);
    const mode = await prisma.gameMode.findUniqueOrThrow({ where: { name: "SPRINT_DUEL" } });
    const rating = await prisma.userRating.create({ data: { userId: a.id, gameModeId: mode.id } });
    expect([rating.rating, rating.gamesPlayed]).toEqual([1000, 0]);
    expect((await prisma.follow.create({ data: { senderId: a.id, receiverId: b.id } })).status).toBe("PENDING");
    const game = await prisma.game.create({ data: { gameModeId: mode.id, seed: "s" } });
    expect(game.status).toBe("WAITING");
    await prisma.game.delete({ where: { id: game.id } });
  });

  test("deleting a user cascades follows/ratings and nulls game.winner_id", async () => {
    const [a, b] = await Promise.all([newUser(), newUser()]);
    const mode = await prisma.gameMode.findUniqueOrThrow({ where: { name: "SPRINT_DUEL" } });
    await prisma.follow.create({ data: { senderId: a.id, receiverId: b.id } });
    await prisma.userRating.create({ data: { userId: a.id, gameModeId: mode.id } });
    const game = await prisma.game.create({
      data: {
        gameModeId: mode.id,
        seed: "s",
        winnerId: a.id,
        players: { create: { userId: a.id, ratingBefore: 1000, ratingAfter: 1010, outcome: "WIN", endedAt: new Date() } },
      },
    });

    await prisma.user.delete({ where: { id: a.id } });
    expect(await prisma.follow.count({ where: { senderId: a.id } })).toBe(0);
    expect(await prisma.userRating.count({ where: { userId: a.id } })).toBe(0);
    expect(await prisma.gamePlayer.count({ where: { userId: a.id } })).toBe(0);
    expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).winnerId).toBeNull();
    await prisma.game.delete({ where: { id: game.id } });
  });
});
