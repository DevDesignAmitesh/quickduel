import Link from "next/link";
import type { GameMode } from "@/lib/api/types";
import { gameModeDisplay } from "@/lib/display";
import { isLiveMode } from "@/lib/modes";

type GamesProps = {
  gameModes: GameMode[];
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
};

const CardBody = ({ mode, live }: { mode: GameMode; live: boolean }) => {
  const display = gameModeDisplay[mode.name];
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-display text-2xl">{display.title}</h3>
        {live ? (
          <span className="rounded-full border-2 border-ink bg-paper px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide">Play</span>
        ) : (
          <span className="rounded-full border-2 border-ink bg-ink px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-cream">
            Coming soon
          </span>
        )}
      </div>
      <p className="mt-auto text-sm font-medium">{display.subtitle}</p>
      <p className="font-mono text-xs text-ink/70">
        {mode.durationS}s · {mode.players} players
      </p>
    </>
  );
};

export const Games = ({ gameModes, loading, error, onRetry }: GamesProps) => (
  <section className="mt-8">
    <h2 className="mb-4 font-display text-2xl">Games</h2>

    {error && (
      <div className="mb-4 flex items-center gap-3 text-sm font-medium">
        <p>{error}</p>
        {onRetry && (
          <button onClick={onRetry} className="cursor-pointer underline">
            Retry
          </button>
        )}
      </div>
    )}

    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 2xl:grid-cols-3">
      {loading &&
        [0, 1].map((i) => <div key={i} className="h-40 animate-pulse rounded-brut-lg border-[3px] border-ink/20 bg-paper" />)}

      {!loading &&
        // live modes first
        [...gameModes]
          .filter((m) => gameModeDisplay[m.name]) // skip modes this client doesn't know yet
          .sort((a, b) => Number(isLiveMode(b.name)) - Number(isLiveMode(a.name)))
          .map((mode) => {
            const base = `flex h-40 flex-col gap-1 rounded-brut-lg border-[3px] border-ink p-5 ${gameModeDisplay[mode.name].color}`;
            return isLiveMode(mode.name) ? (
              <Link key={mode.id} href={`/game/new/search?mode=${mode.name}`} className={`${base} brut-press shadow-brut`}>
                <CardBody mode={mode} live />
              </Link>
            ) : (
              <div key={mode.id} aria-disabled className={`${base} cursor-not-allowed opacity-45 grayscale`}>
                <CardBody mode={mode} live={false} />
              </div>
            );
          })}
    </div>
  </section>
);
