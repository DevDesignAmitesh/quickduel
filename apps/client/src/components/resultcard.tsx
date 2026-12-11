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
  WIN: { text: "Victory", color: "bg-brand-lime" },
  LOSS: { text: "Defeat", color: "bg-brand-pink" },
  DRAW: { text: "Draw", color: "bg-brand-sky" },
} as const;

/** "1000 → 1016 (+16)", or a placeholder until the worker has saved the game. */
const RatingChange = ({ player }: { player: CardPlayer }) => {
  if (player.ratingBefore === undefined) return null;
  if (player.ratingAfter === null || player.ratingAfter === undefined) {
    return <p className="font-mono text-xs text-ink/60">rating updating…</p>;
  }
  const delta = player.ratingAfter - player.ratingBefore;
  return (
    <p className="font-mono text-xs">
      {player.ratingBefore} → {player.ratingAfter}{" "}
      <span className="font-bold">
        ({delta >= 0 ? "+" : ""}
        {delta})
      </span>
    </p>
  );
};

const PlayerColumn = ({ player }: { player: CardPlayer }) => (
  <div className="flex flex-1 flex-col items-center gap-2 rounded-brut border-2 border-ink bg-cream p-4">
    <Avatar name={player.name} />
    <p className="max-w-full truncate font-bold">{player.name}</p>
    <RatingChange player={player} />
    <dl className="mt-1 grid w-full grid-cols-2 gap-1 text-center font-mono text-xs">
      <dt className="text-ink/60">correct</dt>
      <dt className="text-ink/60">wrong</dt>
      <dd className="text-lg font-bold">{player.correct}</dd>
      <dd className="text-lg font-bold">{player.wrong}</dd>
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
  const title = me.outcome ? TITLE[me.outcome] : { text: "Game over", color: "bg-paper" };

  return (
    <div className="w-full max-w-xl overflow-hidden rounded-brut-lg border-[3px] border-ink bg-paper shadow-brut-lg">
      <div className={`border-b-[3px] border-ink px-6 py-5 text-center ${title.color}`}>
        <h1 className="font-display text-5xl">{title.text}</h1>
        <p className="mt-2 font-mono text-4xl font-bold">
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
