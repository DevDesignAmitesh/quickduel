import { prisma } from "../index.ts";
import { GameCategory, GameModeName } from "../generated/prisma/client.js";

// Each mode name belongs to exactly one category; the schema can't enforce that, so it lives here.
const gameModes = [
  { name: GameModeName.SPRINT_DUEL, category: GameCategory.MATHS, players: 2, durationS: 60 },
  { name: GameModeName.FASTEST_FINGERS_DUELS, category: GameCategory.MATHS, players: 2, durationS: 60 },
  { name: GameModeName.MIND_SNAP_DUELS, category: GameCategory.MEMORY, players: 2, durationS: 60 },
];

for (const mode of gameModes) {
  await prisma.gameMode.upsert({
    where: { name: mode.name },
    update: mode,
    create: mode,
  });
}

console.log(`Seeded ${gameModes.length} game modes`);
await prisma.$disconnect();
