"use client";

import { ButtonLink } from "@/components/buttons";
import { LoadingScreen } from "@/components/loadingScreen";
import { StatusScreen } from "@/components/statusscreen";
import { useApi } from "@/hooks/useApi";
import { gamesApi } from "@/lib/api/endpoints";
import type { GameDetailsPlayer } from "@/lib/api/types";
import type { PlayerResult } from "@/lib/types";
import { useAuth } from "@/providers/auth-provider";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import ResultPage from "./resultpage";

const POLL_MS = 1_500;
const MAX_POLLS = 20;

const toResult = (p: GameDetailsPlayer): PlayerResult => ({
  name: p.username,
  correct: p.correct,
  wrong: p.wrong,
  outcome: p.outcome,
  ratingBefore: p.ratingBefore,
  ratingAfter: p.ratingAfter,
});

/**
 * Result of a game from GET /games/:id. Right after a game the worker may not have
 * saved it yet (status ENDED, no rating change): poll until it's FINISHED.
 */
const GameResultPage = ({ id }: { id: string }) => {
  const router = useRouter();
  const { user, refreshProfile } = useAuth();
  const { data: game, error, reload } = useApi(() => gamesApi.get(id), [id]);
  const [polls, setPolls] = useState(0);

  const status = game?.status;
  const isPlayer = !!game?.players.some((p) => p.id === user?.id);

  useEffect(() => {
    if (status !== "ENDED" || polls >= MAX_POLLS) return;
    const timer = setTimeout(() => {
      setPolls((n) => n + 1);
      reload();
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [status, polls, reload]);

  // Still being played: that's the game screen's job.
  useEffect(() => {
    if (status === "LIVE" && isPlayer) router.replace(`/game/${id}`);
  }, [status, isPlayer, id, router]);

  // Saved: the header/sidebar rating changed.
  const finished = status === "FINISHED" && isPlayer;
  useEffect(() => {
    if (finished) void refreshProfile();
  }, [finished, refreshProfile]);

  if (error && !game) {
    return (
      <StatusScreen title={error.status === 404 ? "Game not found" : "Something went wrong"} text={error.message}>
        <ButtonLink href="/home" variant="secondary">
          Back to home
        </ButtonLink>
      </StatusScreen>
    );
  }
  if (!game || game.players.length < 2) return <LoadingScreen label="Loading result" />;

  // From the viewer's side when they played; otherwise the winner's (players are best first).
  const mine = game.players.find((p) => p.id === user?.id) ?? game.players[0]!;
  const other = game.players.find((p) => p.id !== mine.id)!;

  return (
    <ResultPage
      me={toResult(mine)}
      opponent={toResult(other)}
      playAgainHref={isPlayer ? `/game/new/search?mode=${game.mode}` : undefined}
    />
  );
};

export default GameResultPage;
