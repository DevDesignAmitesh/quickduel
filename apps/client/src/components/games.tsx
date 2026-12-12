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
        <h3 className="font-display text-3xl leading-none">{display.title}</h3>
        {live ? (
          <span className="shrink-0 whitespace-nowrap rounded-full bg-ink px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-white">Play →</span>
        ) : (
          <span className="shrink-0 whitespace-nowrap rounded-full bg-white/70 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-ink/70">Coming soon</span>
        )}
      </div>
      <p className="mt-auto text-sm font-medium text-ink/80">{display.subtitle}</p>
      <p className="text-xs text-ink/60 tabular-nums">
        {mode.durationS}s · {mode.players} players
      </p>
    </>
  );
};

export const Games = ({ gameModes, loading, error, onRetry }: GamesProps) => (
  <section className="mt-10">
    <h2 className="mb-4 font-display text-4xl">Games</h2>

    {error && (
      <div className="mb-4 flex items-center gap-3 text-sm font-medium">
        <p>{error}</p>
        {onRetry && (
          <button onClick={onRetry} className="cursor-pointer underline underline-offset-4">
            Retry
          </button>
        )}
      </div>
    )}

    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 2xl:grid-cols-3">
      {loading && [0, 1].map((i) => <div key={i} className="h-44 animate-pulse rounded-3xl bg-white/60" />)}

      {!loading &&
        // live modes first
        [...gameModes]
          .filter((m) => gameModeDisplay[m.name]) // skip modes this client doesn't know yet
          .sort((a, b) => Number(isLiveMode(b.name)) - Number(isLiveMode(a.name)))
          .map((mode) => {
            const base = `flex h-44 flex-col gap-1 rounded-3xl border border-white/80 p-6 shadow-soft ${gameModeDisplay[mode.name].color}`;
            return isLiveMode(mode.name) ? (
              <Link key={mode.id} href={`/game/new/search?mode=${mode.name}`} className={`${base} lift`}>
                <CardBody mode={mode} live />
              </Link>
            ) : (
              <div key={mode.id} aria-disabled className={`${base} cursor-not-allowed opacity-55 saturate-50`}>
                <CardBody mode={mode} live={false} />
              </div>
            );
          })}
    </div>
  </section>
);
