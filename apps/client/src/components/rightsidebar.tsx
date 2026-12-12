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
    <aside className="px-4 pb-6 lg:w-72 lg:shrink-0 lg:py-6 lg:pl-0">
      <div className="glass rounded-3xl p-5">
        <div className="mb-3 flex items-center justify-between">
          <p className="font-display text-2xl">Your ratings</p>
          <button
            type="button"
            onClick={refreshProfile}
            aria-label="Refresh ratings"
            className="grid h-8 w-8 cursor-pointer place-items-center rounded-full text-ink/60 transition hover:bg-white hover:text-ink"
          >
            <IoReload />
          </button>
        </div>
        <div className="flex flex-col gap-2">
          {[...LIVE_MODES].map((mode) => {
            const display = gameModeDisplay[mode as GameModeName];
            const { rating, gamesPlayed } = modeRating(ratings, mode as GameModeName);
            return (
              <div key={mode} className={`flex items-center justify-between rounded-2xl px-4 py-3 ${display.color}`}>
                <div>
                  <p className="text-sm font-semibold">{display.title}</p>
                  <p className="text-xs text-ink/65">{gamesPlayed} games</p>
                </div>
                <p className="font-display text-4xl leading-none tabular-nums">{rating}</p>
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
};
