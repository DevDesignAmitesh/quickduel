"use client";

import { Avatar } from "@/components/avatar";
import { Button } from "@/components/buttons";
import { Input } from "@/components/inputs";
import type { BodmasQuestion, GamePlayer } from "@/lib/types";
import { useState, type FormEvent } from "react";

const OPERATION_SYMBOL: Record<BodmasQuestion["operation"], string> = {
  ADD: "+",
  SUB: "−",
  MUL: "×",
  DIV: "÷",
};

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
    <form onSubmit={submit} className="flex w-full flex-col gap-2">
      <div className="flex gap-3">
        <Input
          value={answer}
          onChange={(e) => setAnswer(e.target.value.replace(/[^0-9-]/g, ""))}
          placeholder="Your answer"
          inputMode="numeric"
          autoFocus
          big
          disabled={disabled}
        />
        <Button type="submit" disabled={disabled} className="h-16! px-8!">
          Go
        </Button>
      </div>
      <p className={`h-5 text-center text-sm font-bold ${wrong ? "text-brand-pink" : "text-transparent"}`}>Wrong — try again</p>
    </form>
  );
};

const PlayerCard = ({ player, align, note }: { player: GamePlayer; align: "left" | "right"; note?: string }) => (
  <div className={`flex min-w-0 flex-1 items-center gap-3 ${align === "right" ? "flex-row-reverse text-right" : ""}`}>
    <Avatar name={player.username} />
    <div className="min-w-0">
      <p className="truncate text-sm font-bold">{player.username}</p>
      <p className="font-mono text-xs text-ink/60">{note ?? player.rating}</p>
    </div>
    <p className="mx-1 font-mono text-3xl font-bold">{player.score}</p>
  </div>
);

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
}) => (
  <div className="flex min-h-screen w-full justify-center bg-grid px-4 py-6">
    {isTimeUp && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 px-4">
        <div className="rounded-brut-lg border-[3px] border-ink bg-brand-yellow px-8 py-10 text-center shadow-brut-lg">
          <p className="font-display text-4xl">Time&apos;s up!</p>
          <p className="mt-2 font-medium">Counting the score…</p>
        </div>
      </div>
    )}

    <div className="flex w-full max-w-2xl flex-col gap-6">
      {/* scoreboard */}
      <div className="flex items-center gap-3 rounded-brut-lg border-[3px] border-ink bg-paper p-3 shadow-brut sm:p-4">
        <PlayerCard player={me} align="left" />
        <div
          className={`grid h-14 w-14 shrink-0 place-items-center rounded-full border-[3px] border-ink font-mono text-xl font-bold ${
            secondsLeft <= 10 ? "bg-brand-pink" : "bg-brand-yellow"
          }`}
        >
          {secondsLeft}
        </div>
        <PlayerCard player={opponent} align="right" note={opponent.connected === false ? "reconnecting…" : undefined} />
      </div>

      {/* question */}
      <div className="grid flex-1 place-items-center rounded-brut-lg border-[3px] border-ink bg-paper py-16 shadow-brut">
        {question ? (
          <div className="flex items-end gap-4 font-mono text-5xl font-bold sm:text-6xl">
            <span>{OPERATION_SYMBOL[question.operation]}</span>
            <div className="flex flex-col items-end border-b-4 border-ink pb-2">
              <span>{question.operand1}</span>
              <span>{question.operand2}</span>
            </div>
          </div>
        ) : (
          <p className="font-mono text-ink/50">…</p>
        )}
      </div>

      <AnswerForm
        key={`${question?.id ?? "none"}-${feedback?.seq ?? 0}`}
        disabled={isTimeUp || !question}
        wrong={feedback?.ok === false}
        onSubmit={onSubmit}
      />
    </div>
  </div>
);

export default GamePage;
