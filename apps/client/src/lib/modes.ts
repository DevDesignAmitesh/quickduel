import type { GameModeName } from "./api/types";

/** Modes the game servers can run today; the others show as "coming soon". */
export const LIVE_MODES: ReadonlySet<string> = new Set<GameModeName>(["SPRINT_DUEL"]);

export const isLiveMode = (mode: string) => LIVE_MODES.has(mode);
