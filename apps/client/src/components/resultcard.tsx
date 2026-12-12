"use client";

import { Avatar } from "./avatar";
import { ButtonLink } from "./buttons";

type CardPlayer = {
  name: string;
  score: number;
  correct: number;
  wrong: number;
  /** null/undefined: not known yet (game not saved) */
  outcome?: "WIN" | "LOSS" | "DRAW" | null;
  ratingBefore?: number;
  ratingAfter?: number | null;
};

const TITLE = {
  WIN: { text: "Victory", color: "tint-grass" },
  LOSS: { text: "Defeat", color: "tint-rose" },
  DRAW: { text: "Draw", color: "tint-sky" },
} as const;

/** "1000 → 1016 (+16)", or a placeholder until the worker has saved the game. */
const RatingChange = ({ player }: { player: CardPlayer }) => {
  if (player.ratingBefore === undefined) return null;
  if (player.ratingAfter === null || player.ratingAfter === undefined) {
    return <p className="text-xs text-ink/55">rating updating…</p>;
  }
  const delta = player.ratingAfter - player.ratingBefore;
  return (
    <p className="text-xs text-ink/70 tabular-nums">
      {player.ratingBefore} → {player.ratingAfter}{" "}
      <span className={`font-semibold ${delta >= 0 ? "text-leaf" : "text-[#b3264a]"}`}>
        ({delta >= 0 ? "+" : ""}
        {delta})
      </span>
    </p>
  );
};

const PlayerColumn = ({ player }: { player: CardPlayer }) => (
  <div className="flex flex-1 flex-col items-center gap-2 rounded-2xl bg-sky-50/80 p-5">
    <Avatar name={player.name} />
    <p className="max-w-full truncate font-semibold">{player.name}</p>
    <RatingChange player={player} />
    <dl className="mt-1 grid w-full grid-cols-2 gap-1 text-center text-xs">
      <dt className="text-ink/55">correct</dt>
      <dt className="text-ink/55">wrong</dt>
      <dd className="font-display text-3xl leading-none tabular-nums">{player.correct}</dd>
      <dd className="font-display text-3xl leading-none tabular-nums">{player.wrong}</dd>
    </dl>
  </div>
);

export const ResultCard = ({
  me,
  opponent,
  playAgainHref,
}: {
  me: CardPlayer;
  opponent: CardPlayer;
  /** shows a "Play again" button */
  playAgainHref?: string;
}) => {
  const title = me.outcome ? TITLE[me.outcome] : { text: "Game over", color: "tint-sky" };

  return (
    <div className="glass w-full max-w-xl overflow-hidden rounded-3xl">
      <div className={`px-6 py-7 text-center ${title.color}`}>
        <h1 className="font-display text-6xl leading-none italic">{title.text}</h1>
        <p className="mt-3 font-display text-5xl leading-none tabular-nums">
          {me.score} – {opponent.score}
        </p>
      </div>

      <div className="flex flex-col gap-3 p-5 sm:flex-row">
        <PlayerColumn player={me} />
        <PlayerColumn player={opponent} />
      </div>

      <div className="flex flex-wrap justify-center gap-3 px-5 pb-6">
        {playAgainHref && <ButtonLink href={playAgainHref}>Play again</ButtonLink>}
        <ButtonLink href="/home" variant="secondary">
          Back to home
        </ButtonLink>
      </div>
    </div>
  );
};
