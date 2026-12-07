import { CacheManager, cacheKeys, cacheTtl } from "@repo/redis";
import { gameModeRepo } from "../repos/game-mode.repo.ts";

const cache = CacheManager.getInstance();

// Display order for the dashboard (DB order is not guaranteed).
const MODE_ORDER = ["SPRINT_DUEL", "FASTEST_FINGERS_DUELS", "MIND_SNAP_DUELS"];

export const metaService = {
  gameModes: () =>
    cache.remember(cacheKeys.gameModes(), cacheTtl.gameModes, async () =>
      (await gameModeRepo.findAll()).sort((a, b) => MODE_ORDER.indexOf(a.name) - MODE_ORDER.indexOf(b.name)),
    ),
};
