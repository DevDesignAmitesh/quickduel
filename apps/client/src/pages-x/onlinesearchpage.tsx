"use client";

import { Button, ButtonLink } from "@/components/buttons";
import { Logo } from "@/components/logo";
import { StatusScreen } from "@/components/statusscreen";
import { isLiveMode } from "@/lib/modes";
import { useRealtime } from "@/providers/realtime-provider";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

const OnlineSearchPage = ({ mode }: { mode: string }) => {
  const router = useRouter();
  const { state, client } = useRealtime();
  const supported = isLiveMode(mode); // also guards hand-typed URLs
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
      <StatusScreen title="Coming soon" text="This mode isn't live yet. Try Sprint Duel.">
        <ButtonLink href="/home" variant="secondary">
          Back to home
        </ButtonLink>
      </StatusScreen>
    );
  }

  if (status === "replaced") {
    return (
      <StatusScreen title="Open somewhere else" text="Your account connected from another tab or device.">
        <Button onClick={() => client.reconnect()}>Play here</Button>
        <ButtonLink href="/home" variant="secondary">
          Back to home
        </ButtonLink>
      </StatusScreen>
    );
  }

  return (
    <div className="flex min-h-screen w-full flex-col items-center justify-center gap-10 bg-grid px-4 py-10">
      <div className="flex flex-col items-center gap-2 text-center">
        <p className="font-display text-2xl sm:text-3xl">{label}</p>
        {state.online !== null && <p className="font-mono text-xs uppercase tracking-widest text-ink/60">{state.online} online</p>}
      </div>

      {/* radar */}
      <div className="relative grid h-64 w-64 place-items-center rounded-full border-[3px] border-ink bg-paper shadow-brut">
        <div className="absolute h-44 w-44 rounded-full border-2 border-dashed border-ink/30" />
        <div className="absolute h-24 w-24 rounded-full border-2 border-dashed border-ink/30" />
        <div className="absolute inset-0 animate-spin-slow">
          <div className="absolute top-1/2 left-1/2 h-1/2 w-1 origin-top -translate-x-1/2 rounded-full bg-ink" />
          <div className="absolute bottom-6 left-1/2 h-4 w-4 -translate-x-1/2 rounded-full border-2 border-ink bg-brand-yellow" />
        </div>
        <div className="relative rounded-brut border-[3px] border-ink bg-cream px-3 py-1">
          <Logo link={false} />
        </div>
      </div>

      <div className="flex flex-wrap justify-center gap-3">
        {failed && <Button onClick={() => client.search()}>Try again</Button>}
        <Button variant="secondary" onClick={cancel}>
          Cancel search
        </Button>
      </div>
    </div>
  );
};

export default OnlineSearchPage;
