"use client";

import { GrayButton, GreenButton } from "@/components/buttons";
import { Logo } from "@/components/logo";
import { useRealtime } from "@/providers/realtime-provider";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Modes the game servers can run today. */
const LIVE_MODES = new Set(["SPRINT_DUEL"]);

const OnlineSearchPage = ({ mode }: { mode: string }) => {
  const router = useRouter();
  const { state, client } = useRealtime();
  const supported = LIVE_MODES.has(mode);
  const { status, match, error } = state;

  // Join the queue once the socket is open (again after a reconnect: the gateway
  // cancels a search when its socket drops). Leaving the page cancels it.
  useEffect(() => {
    if (!supported || status !== "open") return;
    client.search();
    return () => client.cancelSearch();
  }, [supported, status, client]);

  // Matched (or the gateway resumed a game we were already in): go play.
  const liveGid = match && !match.end ? match.gid : null;
  useEffect(() => {
    if (liveGid) router.replace(`/game/${liveGid}`);
  }, [liveGid, router]);

  const cancel = () => {
    client.cancelSearch();
    router.push("/home");
  };

  let label = "SEARCHING FOR OPPONENT";
  if (status === "connecting" || status === "reconnecting") label = "CONNECTING";
  if (error?.code === "ALREADY_IN_GAME") label = "REJOINING YOUR GAME";
  // The gateway couldn't queue us (a server-side error): offer a retry.
  const failed = status === "open" && error?.code === "INTERNAL" && !state.searching && !liveGid;
  if (failed) label = "COULDN'T JOIN THE QUEUE";
  if (liveGid) label = "OPPONENT FOUND";

  if (!supported) {
    return (
      <div className="flex min-h-screen w-full flex-col items-center justify-center gap-6 bg-neutral-900 px-4 text-center">
        <p className="font-bebas text-3xl tracking-[0.18em] text-neutral-50">COMING SOON</p>
        <p className="font-nuni text-sm text-neutral-400">This mode isn&apos;t live yet. Try Sprint Duel.</p>
        <GrayButton onClick={() => router.push("/home")} label="Back to home" />
      </div>
    );
  }

  if (status === "replaced") {
    return (
      <div className="flex min-h-screen w-full flex-col items-center justify-center gap-6 bg-neutral-900 px-4 text-center">
        <p className="font-bebas text-3xl tracking-[0.18em] text-neutral-50">OPEN SOMEWHERE ELSE</p>
        <p className="font-nuni text-sm text-neutral-400">Your account connected from another tab or device.</p>
        <GreenButton onClick={() => client.reconnect()} label="Play here" />
        <GrayButton onClick={() => router.push("/home")} label="Back to home" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen w-full flex-col items-center justify-center gap-10 bg-neutral-900 px-4 py-10 sm:gap-16">
      {/* TEXT */}
      <div className="mb-4 flex flex-col items-center gap-2 sm:mb-6">
        <p className="text-center font-nuni text-sm tracking-widest text-neutral-400">{label}</p>
        {state.online !== null && (
          <p className="font-nuni text-xs text-neutral-500">{state.online} online</p>
        )}
      </div>
      {/* RADAR */}
      <div className="relative flex h-56 w-56 items-center justify-center sm:h-64 sm:w-64">
        {/* grid background */}
        <div className="absolute inset-0 bg-[linear-gradient(to_right,#262626_1px,transparent_1px),linear-gradient(to_bottom,#262626_1px,transparent_1px)] bg-size-[2rem_2rem]" />

        {/* circles */}
        <div className="absolute h-32 w-32 rounded-full border border-white/20 sm:h-40 sm:w-40" />
        <div className="absolute h-48 w-48 rounded-full border border-white/10 sm:h-56 sm:w-56" />
        <div className="absolute h-60 w-60 rounded-full border border-white/5 sm:h-72 sm:w-72" />

        {/* sweeping radar line */}
        <div className="absolute w-full h-full animate-spin-slow">
          <div className="absolute left-1/2 top-1/2 w-0.5 h-1/2 bg-linear-to-t from-white/80 to-transparent origin-bottom" />
        </div>

        {/* moving dot */}
        <div className="absolute w-full h-full animate-spin-slow">
          <div className="absolute left-1/2 top-4 w-3 h-3 bg-green-400 rounded-full -translate-x-1/2 shadow-[0_0_10px_#4ade80]" />
        </div>

        {/* center logo */}
        <Logo type="header" />
      </div>
      {failed && <GreenButton onClick={() => client.search()} label="Try again" />}
      <GrayButton onClick={cancel} label="Cancel search" />
    </div>
  );
};

export default OnlineSearchPage;
