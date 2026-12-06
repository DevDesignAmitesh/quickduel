import type { Games as Game } from "@/lib/types";
import Image from "next/image";
import Link from "next/link";

export const Games = ({ games }: { games: Game[] }) => {
  return (
    <div className="mt-10 relative">
      <h1 className="mb-5 w-full text-left font-bebas text-xl font-extrabold tracking-[0.2em] text-neutral-100 uppercase sm:text-2xl">
        ONLINE MULTIPLAYER GAMES
      </h1>

      <div className="grid w-full grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-3">
        {games.map((game) => (
          <Link
            href="/game/demo/search"
            key={game.id}
            className={`relative aspect-[16/10] w-full cursor-pointer overflow-hidden rounded-xl p-4 sm:aspect-video ${game.bgColor}`}
          >
            <div className="px-6 sm:px-10">
              <Image
                unoptimized
                src={game.image}
                alt={game.title}
                fill
                className="object-contain object-bottom"
              />
            </div>

            <div className="relative z-10">
              <h3 className="font-nuni text-sm leading-tight font-extrabold text-white sm:text-base">
                {game.title}
              </h3>
              <p className="font-nuni text-xs text-white/80 sm:text-sm">
                {game.subtitle}
              </p>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
};
