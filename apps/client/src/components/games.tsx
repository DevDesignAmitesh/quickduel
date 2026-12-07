import type { GameMode } from "@/lib/api/types";
import { gameModeDisplay } from "@/lib/display";
import Image from "next/image";
import Link from "next/link";

type GamesProps = {
  gameModes: GameMode[];
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
};

export const Games = ({ gameModes, loading, error, onRetry }: GamesProps) => {
  return (
    <div className="mt-10 relative">
      <h1 className="mb-5 w-full text-left font-bebas text-xl font-extrabold tracking-[0.2em] text-neutral-100 uppercase sm:text-2xl">
        ONLINE MULTIPLAYER GAMES
      </h1>

      {error && (
        <div className="flex items-center gap-3 font-nuni text-sm text-red-400">
          <p>{error}</p>
          {onRetry && (
            <button onClick={onRetry} className="cursor-pointer underline">
              Retry
            </button>
          )}
        </div>
      )}

      <div className="grid w-full grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-3">
        {loading &&
          [0, 1].map((i) => (
            <div key={i} className="aspect-[16/10] w-full animate-pulse rounded-xl bg-neutral-800 sm:aspect-video" />
          ))}

        {!loading &&
          gameModes.map((mode) => {
            const display = gameModeDisplay[mode.name];
            if (!display) return null; // a mode the client doesn't know yet

            return (
              <Link
                href={`/game/demo/search?mode=${mode.name}`}
                key={mode.id}
                className={`relative aspect-[16/10] w-full cursor-pointer overflow-hidden rounded-xl p-4 sm:aspect-video ${display.bgColor}`}
              >
                {display.imageStyle === "scene" ? (
                  <div className="px-6 sm:px-10">
                    <Image unoptimized src={display.image} alt={display.title} fill className="object-contain object-bottom" />
                  </div>
                ) : (
                  <Image
                    unoptimized
                    src={display.image}
                    alt={display.title}
                    width={160}
                    height={160}
                    className="absolute right-4 bottom-4 h-1/2 w-auto object-contain opacity-90"
                  />
                )}

                <div className="relative z-10">
                  <h3 className="font-nuni text-sm leading-tight font-extrabold text-white sm:text-base">
                    {display.title}
                  </h3>
                  <p className="font-nuni text-xs text-white/80 sm:text-sm">
                    {display.subtitle} · {mode.durationS}s · {mode.players}P
                  </p>
                </div>
              </Link>
            );
          })}
      </div>
    </div>
  );
};
