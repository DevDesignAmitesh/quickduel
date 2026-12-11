"use client";

import { Button, ButtonLink } from "@/components/buttons";
import { LoadingScreen } from "@/components/loadingScreen";
import { StatusScreen } from "@/components/statusscreen";
import { ApiError } from "@/lib/api/client";
import { gamesApi } from "@/lib/api/endpoints";
import type { BodmasQuestion } from "@/lib/types";
import { useAuth } from "@/providers/auth-provider";
import { useRealtime } from "@/providers/realtime-provider";
import type { ClientQuestion } from "@repo/validators";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import GamePage from "./gamepage";

const OPERATION: Record<ClientQuestion["operator"], BodmasQuestion["operation"]> = {
  "+": "ADD",
  "-": "SUB",
  "*": "MUL",
  "/": "DIV",
};

const toBodmas = (q: ClientQuestion): BodmasQuestion => ({
  id: q.id,
  operation: OPERATION[q.operator],
  operand1: q.topOperand,
  operand2: q.bottomOperand,
});

/** Why there is no live match for this id on our socket. */
type Fallback = "rejoining" | "in-progress" | "not-found" | "error";

/** The live duel: state comes from the gateway socket, answers go back through it. */
const LiveGamePage = ({ id }: { id: string }) => {
  const router = useRouter();
  const { user } = useAuth();
  const { state, client } = useRealtime();
  const match = state.match?.gid === id ? state.match : null;
  const [now, setNow] = useState(() => Date.now());
  const [fallback, setFallback] = useState<Fallback | null>(null);

  // Clock for the countdown.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);

  // Game over: show the result.
  const ended = !!match?.end;
  useEffect(() => {
    if (ended) router.replace(`/game/${id}/result`);
  }, [ended, id, router]);

  // No match for this id on our socket (reload before RESUME arrives, old link…):
  // after a short wait, ask the API what this game is.
  const hasMatch = !!match;
  const open = state.status === "open";
  useEffect(() => {
    if (hasMatch || !open) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const game = await gamesApi.get(id);
        if (!active) return;
        if (game.status !== "LIVE") router.replace(`/game/${id}/result`);
        else setFallback(game.players.some((p) => p.id === user?.id) ? "rejoining" : "in-progress");
      } catch (e) {
        if (active) setFallback(e instanceof ApiError && e.status === 404 ? "not-found" : "error");
      }
    }, 1500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [hasMatch, open, id, router, user?.id]);

  if (state.status === "replaced") {
    return (
      <StatusScreen title="Open somewhere else" text="Your account connected from another tab or device.">
        <Button onClick={() => client.reconnect()}>Play here</Button>
      </StatusScreen>
    );
  }

  if (!match) {
    if (fallback === "not-found")
      return (
        <StatusScreen title="Game not found" text="This game doesn't exist or has expired.">
          <ButtonLink href="/home" variant="secondary">
            Back to home
          </ButtonLink>
        </StatusScreen>
      );
    if (fallback === "in-progress")
      return (
        <StatusScreen title="Game in progress" text="Watching other players' games isn't supported yet.">
          <ButtonLink href="/home" variant="secondary">
            Back to home
          </ButtonLink>
        </StatusScreen>
      );
    if (fallback === "error")
      return (
        <StatusScreen title="Something went wrong" text="Couldn't load this game.">
          <ButtonLink href="/home" variant="secondary">
            Back to home
          </ButtonLink>
        </StatusScreen>
      );
    return <LoadingScreen label={state.status === "open" ? "Joining game" : "Connecting"} />;
  }

  const score = (uid: string) => match.players.find((p) => p.uid === uid);
  const question = match.question ? toBodmas(match.question) : null;
  const secondsLeft = Math.max(0, Math.ceil((match.endAt - now) / 1000));
  const feedback =
    match.lastAnswer && match.question && match.lastAnswer.qid === match.question.id
      ? { ok: match.lastAnswer.ok, seq: match.lastAnswer.seq }
      : null;

  return (
    <GamePage
      question={question}
      me={{ username: user?.username ?? "you", rating: match.you.rating, score: score(match.you.uid)?.correct ?? 0 }}
      opponent={{
        username: match.opponent.username ?? "opponent",
        rating: match.opponent.rating,
        score: score(match.opponent.uid)?.correct ?? 0,
        connected: score(match.opponent.uid)?.connected,
      }}
      secondsLeft={secondsLeft}
      isTimeUp={secondsLeft === 0}
      feedback={feedback}
      onSubmit={(answer) => match.question && client.answer(id, match.question.id, answer)}
    />
  );
};

export default LiveGamePage;
