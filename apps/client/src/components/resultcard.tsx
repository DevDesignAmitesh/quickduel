"use client";

import { useCallback, useMemo } from "react";
import { GrayButton, GreenButton } from "./buttons";
import { useRouter } from "next/navigation";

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
  WIN: { text: "VICTORY", color: "text-green-400" },
  LOSS: { text: "DEFEAT", color: "text-pink-500" },
  DRAW: { text: "DRAW", color: "text-neutral-200" },
} as const;

/** "1000 → 1016 (+16)", or a placeholder until the worker has saved the game. */
const RatingChange = ({ player }: { player: CardPlayer }) => {
  if (player.ratingBefore === undefined) return null;
  if (player.ratingAfter === null || player.ratingAfter === undefined) {
    return <p className="font-nuni text-xs text-neutral-500">rating updating…</p>;
  }
  const delta = player.ratingAfter - player.ratingBefore;
  const color = delta > 0 ? "text-green-400" : delta < 0 ? "text-pink-500" : "text-neutral-400";
  return (
    <p className="font-nuni text-xs text-neutral-400">
      {player.ratingBefore} → {player.ratingAfter}{" "}
      <span className={color}>({delta >= 0 ? "+" : ""}{delta})</span>
    </p>
  );
};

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
  const getInitial = useCallback(
    (name: string) => name.charAt(0).toUpperCase(),
    [],
  );

  const total1 = useMemo(() => {
    return me.correct + me.wrong;
  }, [me]);
  const total2 = useMemo(() => {
    return opponent.correct + opponent.wrong;
  }, [opponent]);

  const router = useRouter();

  return (
    <div className="flex w-full items-center justify-center text-white">
      <div className="relative w-full max-w-xl overflow-hidden rounded-2xl border border-neutral-700 bg-linear-to-br from-neutral-900 to-neutral-800 p-4 sm:p-6">
        {/* TITLE */}
        <div className="text-center mb-6">
          {me.outcome ? (
            <h1 className={`font-bebas text-5xl font-bold tracking-widest sm:text-6xl ${TITLE[me.outcome].color}`}>
              {TITLE[me.outcome].text}
            </h1>
          ) : (
            <h1 className="font-bebas text-5xl font-bold tracking-widest text-neutral-300 sm:text-6xl">
              GAME OVER
            </h1>
          )}
        </div>

        {/* SCORE */}
        <div className="mb-6 flex items-center justify-between gap-3 px-2 sm:px-10">
          <p className="text-4xl font-bold text-neutral-400 sm:text-5xl">{me.score}</p>
          <p className="text-2xl text-neutral-500">-</p>
          <p className="text-4xl font-bold text-white sm:text-5xl">{opponent.score}</p>
        </div>

        {/* PLAYERS */}
        <div className="mb-8 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
          {/* PLAYER 1 */}
          <div className="flex flex-col items-center gap-2">
            <div className="flex items-center gap-2 rounded-md bg-neutral-800 px-3 py-2">
              <div className="w-6 h-6 bg-purple-600 rounded flex items-center justify-center text-xs">
                {getInitial(me.name)}
              </div>
              <span className="max-w-28 truncate text-sm sm:max-w-none">{me.name}</span>
            </div>
            <RatingChange player={me} />
          </div>

          {/* PLAYER 2 */}
          <div className="flex flex-col items-center gap-2">
            <div className="flex items-center gap-2 rounded-md bg-neutral-800 px-3 py-2">
              <div className="w-6 h-6 bg-neutral-700 rounded flex items-center justify-center text-xs">
                {getInitial(opponent.name)}
              </div>
              <span className="max-w-28 truncate text-sm sm:max-w-none">{opponent.name}</span>
            </div>
            <RatingChange player={opponent} />
          </div>
        </div>

        {/* STATS */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {/* PLAYER 1 STATS */}
          <div className="bg-neutral-800/60 rounded-xl p-4 space-y-3">
            <p className="text-xs text-neutral-400 uppercase tracking-widest">
              Stats
            </p>

            <div className="flex justify-between text-sm">
              <span>Correct</span>
              <span>{me.correct}</span>
            </div>

            <div className="flex justify-between text-sm">
              <span>Incorrect</span>
              <span>{me.wrong}</span>
            </div>

            <div className="flex justify-between text-sm text-neutral-400">
              <span>Total</span>
              <span>{total1}</span>
            </div>
          </div>

          {/* PLAYER 2 STATS */}
          <div className="bg-neutral-800/60 rounded-xl p-4 space-y-3">
            <p className="text-xs text-neutral-400 uppercase tracking-widest">
              Stats
            </p>

            <div className="flex justify-between text-sm">
              <span>Correct</span>
              <span>{opponent.correct}</span>
            </div>

            <div className="flex justify-between text-sm">
              <span>Incorrect</span>
              <span>{opponent.wrong}</span>
            </div>

            <div className="flex justify-between text-sm text-neutral-400">
              <span>Total</span>
              <span>{total2}</span>
            </div>
          </div>
        </div>

        {/* HOME BUTTON */}
        <div className="flex w-full flex-col items-center gap-4 py-6 sm:flex-row sm:justify-center">
          {playAgainHref && (
            <GreenButton onClick={() => router.push(playAgainHref)} label="Play again" />
          )}
          <GrayButton onClick={() => router.push("/home")} label="Back to home" />
        </div>
      </div>
    </div>
  );
};
