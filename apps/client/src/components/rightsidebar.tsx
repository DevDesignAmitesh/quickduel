"use client";

import { IoReload } from "react-icons/io5";
import { gameModeDisplay, modeRating } from "@/lib/display";
import { LIVE_MODES } from "@/lib/modes";
import type { GameModeName } from "@/lib/api/types";
import { useAuth } from "@/providers/auth-provider";

/** Ratings for the modes you can actually play. */
export const RightSideBar = () => {
  const { myProfile, refreshProfile } = useAuth();
  const ratings = myProfile?.ratings ?? [];

  return (
    <aside className="px-4 pb-6 lg:w-72 lg:shrink-0 lg:py-6">
      <div className="rounded-brut-lg border-[3px] border-ink bg-paper p-4 shadow-brut">
        <div className="mb-3 flex items-center justify-between">
          <p className="font-mono text-xs font-bold uppercase tracking-widest">Your ratings</p>
          <button type="button" onClick={refreshProfile} aria-label="Refresh ratings" className="cursor-pointer">
            <IoReload />
          </button>
        </div>
        <div className="flex flex-col gap-2">
          {[...LIVE_MODES].map((mode) => {
            const display = gameModeDisplay[mode as GameModeName];
            const { rating, gamesPlayed } = modeRating(ratings, mode as GameModeName);
            return (
              <div key={mode} className={`flex items-center justify-between rounded-brut border-2 border-ink px-3 py-2.5 ${display.color}`}>
                <div>
                  <p className="text-sm font-bold">{display.title}</p>
                  <p className="text-xs text-ink/70">{gamesPlayed} games</p>
                </div>
                <p className="font-mono text-2xl font-bold">{rating}</p>
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
};
