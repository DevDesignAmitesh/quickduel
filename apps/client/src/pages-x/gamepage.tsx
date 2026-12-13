"use client";

import { Avatar } from "@/components/avatar";
import { Input } from "@/components/inputs";
import type { BodmasQuestion, GamePlayer } from "@/lib/types";
import { useState } from "react";

const OPERATION_SYMBOL: Record<BodmasQuestion["operation"], string> = {
  ADD: "+",
  SUB: "−",
  MUL: "×",
  DIV: "÷",
};

/** The correct answer, worked out locally so the box can send itself (the server re-checks it). */
const solve = ({ operation, operand1: a, operand2: b }: BodmasQuestion): number => {
  switch (operation) {
    case "ADD":
      return a + b;
    case "SUB":
      return a - b;
    case "MUL":
      return a * b;
    case "DIV":
      return a / b;
  }
};

/**
 * Answer box for one question: sends the answer the moment what you've typed is right,
 * no Enter or button needed. Remounted (cleared) for every new question or result.
 */
const AnswerBox = ({
  question,
  disabled,
  wrong,
  onSubmit,
}: {
  question: BodmasQuestion | null;
  disabled: boolean;
  wrong: boolean;
  onSubmit?: (answer: number) => void;
}) => {
  const [answer, setAnswer] = useState("");
  const [sent, setSent] = useState(false);

  const change = (raw: string) => {
    const typed = raw.replace(/[^0-9-]/g, "");
    setAnswer(typed);
    if (sent || disabled || !question || typed.trim() === "") return;
    const value = Number(typed);
    if (Number.isFinite(value) && value === solve(question)) {
      setSent(true); // once per question: the next one remounts this box
      onSubmit?.(value);
    }
  };

  return (
    <div className="flex w-full flex-col gap-2">
      <Input
        value={answer}
        onChange={(e) => change(e.target.value)}
        placeholder="Type the answer"
        inputMode="numeric"
        autoFocus
        big
        disabled={disabled}
      />
      <p className={`h-6 text-center text-sm font-semibold ${wrong ? "text-[#b3264a]" : "text-transparent"}`}>Wrong — try again</p>
    </div>
  );
};

const PlayerCard = ({ player, align, note }: { player: GamePlayer; align: "left" | "right"; note?: string }) => (
  <div className={`flex min-w-0 flex-1 items-center gap-3 ${align === "right" ? "flex-row-reverse text-right" : ""}`}>
    <Avatar name={player.username} />
    <div className="min-w-0">
      <p className="truncate text-sm font-semibold">{player.username}</p>
      <p className="text-xs text-ink/75 tabular-nums">{note ?? player.rating}</p>
    </div>
    <p className="mx-1 font-display text-5xl leading-none tabular-nums">{player.score}</p>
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
  <div className="flex min-h-screen w-full justify-center px-4 py-6">
    {isTimeUp && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/35 px-4 backdrop-blur-sm">
        <div className="tint-sun rounded-3xl border border-white px-10 py-10 text-center shadow-lift">
          <p className="font-display text-6xl leading-none italic">Time&apos;s up!</p>
          <p className="mt-3 font-medium text-ink/75">Counting the score…</p>
        </div>
      </div>
    )}

    <div className="flex w-full max-w-2xl flex-col gap-6">
      {/* scoreboard */}
      <div className="glass flex items-center gap-3 rounded-full p-2 pr-5 pl-2 sm:p-3 sm:pr-6">
        <PlayerCard player={me} align="left" />
        <div
          className={`grid h-14 w-14 shrink-0 place-items-center rounded-full font-mono text-xl font-bold shadow-soft ring-4 ring-white tabular-nums transition-colors ${
            secondsLeft <= 10 ? "bg-rose text-white" : "bg-sun text-ink"
          }`}
        >
          {secondsLeft}
        </div>
        <PlayerCard player={opponent} align="right" note={opponent.connected === false ? "reconnecting…" : undefined} />
      </div>

      {/* question */}
      <div className="glass grid flex-1 place-items-center rounded-3xl py-16">
        {question ? (
          <div className="flex items-end gap-4 font-mono text-5xl font-bold sm:text-6xl">
            <span>{OPERATION_SYMBOL[question.operation]}</span>
            <div className="flex flex-col items-end border-b-4 border-ink/80 pb-2">
              <span>{question.operand1}</span>
              <span>{question.operand2}</span>
            </div>
          </div>
        ) : (
          <p className="font-display text-3xl text-ink/70 italic">…</p>
        )}
      </div>

      <AnswerBox
        key={`${question?.id ?? "none"}-${feedback?.seq ?? 0}`}
        question={question}
        disabled={isTimeUp || !question}
        wrong={feedback?.ok === false}
        onSubmit={onSubmit}
      />
    </div>
  </div>
);

export default GamePage;
