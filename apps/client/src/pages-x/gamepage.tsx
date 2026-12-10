"use client";

import { GreenInput } from "@/components/inputs";
import type { BodmasQuestion, GamePlayer } from "@/lib/types";
import { useState, type FormEvent } from "react";

const OPERATION_SYMBOL: Record<BodmasQuestion["operation"], string> = {
  ADD: "+",
  SUB: "-",
  MUL: "×",
  DIV: "÷",
};

const getInitial = (name: string) => name.charAt(0).toUpperCase();

/** Answer box for one question; remounted (cleared) after every result. */
const AnswerForm = ({
  disabled,
  wrong,
  onSubmit,
}: {
  disabled: boolean;
  wrong: boolean;
  onSubmit?: (answer: number) => void;
}) => {
  const [answer, setAnswer] = useState("");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = Number(answer.trim());
    if (answer.trim() === "" || !Number.isFinite(value) || disabled) return;
    onSubmit?.(value);
  };

  return (
    <form onSubmit={submit} className="flex w-full flex-col items-center justify-center gap-4 sm:flex-row">
      <div className="flex w-full flex-col items-center justify-center gap-3">
        <GreenInput
          value={answer}
          onChange={(e) => setAnswer(e.target.value.replace(/[^0-9-]/g, ""))}
          placeholder="ENTER ANSWER"
          type="text"
          focus
          disabled={disabled}
        />
        <p className={`h-4 font-nuni text-xs ${wrong ? "text-pink-500" : "text-transparent"}`}>
          Wrong — try again
        </p>
      </div>
      <button
        type="submit"
        disabled={disabled}
        className="flex cursor-pointer items-center justify-center rounded-md bg-neutral-800 px-6 py-2 text-lg text-neutral-300 transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-60"
        aria-label="Submit answer"
      >
        ❔
      </button>
    </form>
  );
};

const GamePage = ({
  question,
  me,
  opponent,
  secondsLeft,
  isTimeUp,
  onSubmit,
  feedback,
}: {
  question: BodmasQuestion | null;
  me: GamePlayer;
  opponent: GamePlayer & { connected?: boolean };
  secondsLeft: number;
  isTimeUp: boolean;
  onSubmit?: (answer: number) => void;
  /** result of the last answer to `question`; `seq` is unique per result */
  feedback?: { ok: boolean; seq: number } | null;
}) => {

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-neutral-900 px-4 py-6 sm:px-6">
      {isTimeUp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4 backdrop-blur-sm">
          <div className="relative flex max-w-md flex-col items-center justify-center text-center">
            <div className="pointer-events-none absolute h-64 w-64 rounded-full bg-[radial-gradient(circle,rgba(177,250,99,0.28)_0%,rgba(177,250,99,0.12)_30%,rgba(0,0,0,0)_72%)] blur-md" />
            <div className="relative rounded-3xl border border-neutral-700 bg-neutral-900/70 px-6 py-8">
              <div className="mx-auto mb-5 h-20 w-20 rounded-full border border-[#B1FA63]/35 bg-[radial-gradient(circle,rgba(177,250,99,0.35)_0%,rgba(177,250,99,0.12)_45%,rgba(0,0,0,0)_100%)]" />
              <p className="font-bebas text-3xl tracking-[0.18em] text-neutral-50 uppercase">
                Game Finished
              </p>
              <p className="mt-3 font-nuni text-sm text-neutral-300 sm:text-base">
                Waiting for the server to calculate score
              </p>
            </div>
          </div>
        </div>
      )}
      <div className="mx-auto flex min-h-[calc(100vh-3rem)] w-full max-w-2xl flex-col justify-between gap-6">
        {/* header */}
        <div className="flex w-full items-center justify-center">
          <div className="flex w-full flex-wrap items-center justify-between gap-4 rounded-2xl border border-neutral-800 bg-neutral-900/60 px-4 py-4 sm:px-6">
            {/* LEFT PLAYER */}
            <div className="flex min-w-0 flex-1 flex-col items-start justify-center gap-3 sm:items-center">
              <div className="flex min-w-0 items-center justify-center gap-2">
                {/* avatar */}
                <div className="w-10 h-10 rounded-md bg-purple-600 flex items-center justify-center text-white font-semibold">
                  {getInitial(me.username)}
                </div>

                {/* name + rating */}
                <div className="min-w-0 flex flex-col leading-tight">
                  <p className="truncate text-sm font-medium text-white">
                    {me.username}
                  </p>
                  <p className="text-xs text-neutral-400">{me.rating}</p>
                </div>
              </div>

              {/* score */}
              <div className="flex justify-center items-center px-6 py-1 rounded-md bg-neutral-800 text-white text-sm">
                <p>{me.score}</p>
              </div>
            </div>

            {/* CENTER TIMER */}
            <div className="order-3 flex w-full items-center justify-center sm:order-none sm:w-auto">
              <div className="rounded-full bg-neutral-800 px-4 py-1 text-sm font-medium text-cyan-400">
                {secondsLeft}
              </div>
            </div>

            {/* RIGHT PLAYER */}
            <div className="flex min-w-0 flex-1 flex-col items-end gap-3 sm:items-center">
              <div className="flex min-w-0 items-center gap-2">
                {/* name + rating */}
                <div className="min-w-0 flex flex-col leading-tight text-right">
                  <p className="truncate text-sm font-medium text-white">
                    {opponent.username}
                  </p>
                  <p className="text-xs text-neutral-400">
                    {opponent.connected === false ? "reconnecting…" : opponent.rating}
                  </p>
                </div>

                {/* avatar */}
                <div className="w-10 h-10 rounded-md border border-pink-500 flex items-center justify-center text-white font-semibold bg-neutral-700">
                  {getInitial(opponent.username)}
                </div>
              </div>

              {/* score */}
              <div className="flex justify-center items-center px-6 py-1 rounded-md bg-neutral-800 text-white text-sm">
                <p>{opponent.score}</p>
              </div>
            </div>
          </div>
        </div>
        {/* questions sections */}
        <div className="relative w-full flex-1 rounded-2xl border border-neutral-800 py-20 sm:py-24">
          {/* pattern */}
          <div className="absolute opacity-50 z-0 inset-0 h-full w-full bg-[linear-gradient(to_right,#404040_1px,transparent_1px),linear-gradient(to_bottom,#404040_1px,transparent_1px)] bg-size-[6rem_4rem]" />

          {/* content */}
          <div className="z-10 flex h-full w-full items-center justify-center px-4 text-2xl font-semibold text-neutral-50 sm:text-3xl">
            <div className="flex justify-center items-end gap-2">
              {question ? (
                <>
                  <p>{OPERATION_SYMBOL[question.operation]}</p>
                  <div className="flex flex-col text-right">
                    <p>{question.operand1}</p>
                    <p>{question.operand2}</p>
                  </div>
                </>
              ) : (
                <p className="text-base text-neutral-500">…</p>
              )}
            </div>
          </div>
        </div>

        {/* submit area */}
        <AnswerForm
          key={`${question?.id ?? "none"}-${feedback?.seq ?? 0}`}
          disabled={isTimeUp || !question}
          wrong={feedback?.ok === false}
          onSubmit={onSubmit}
        />
      </div>
    </div>
  );
};

export default GamePage;
