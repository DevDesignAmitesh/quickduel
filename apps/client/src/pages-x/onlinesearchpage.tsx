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

  let label = "Searching for an opponent";
  if (status === "connecting" || status === "reconnecting") label = "Connecting";
  if (error?.code === "ALREADY_IN_GAME") label = "Rejoining your game";
  // The gateway couldn't queue us (a server-side error): offer a retry.
  const failed = status === "open" && error?.code === "INTERNAL" && !state.searching && !liveGid;
  if (failed) label = "Couldn't join the queue";
  if (liveGid) label = "Opponent found!";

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
    <div className="flex min-h-screen w-full flex-col items-center justify-center gap-10 px-4 py-10">
      <div className="flex flex-col items-center gap-2 text-center">
        <p className="font-display text-4xl sm:text-5xl">{label}</p>
        {state.online !== null && (
          <p className="inline-flex items-center gap-2 rounded-full bg-white/70 px-3 py-1 text-xs font-semibold text-ink/75 shadow-soft">
            <span className="h-2 w-2 rounded-full bg-grass" />
            {state.online} online
          </p>
        )}
      </div>

      {/* radar */}
      <div className="glass relative grid h-64 w-64 place-items-center rounded-full">
        <div className="absolute h-64 w-64 animate-ping rounded-full bg-sky/15 [animation-duration:2.4s]" />
        <div className="absolute h-44 w-44 rounded-full border border-dashed border-sky-deep/40" />
        <div className="absolute h-24 w-24 rounded-full border border-dashed border-sky-deep/40" />
        <div className="absolute inset-0 animate-spin-slow">
          <div className="absolute top-1/2 left-1/2 h-1/2 w-0.5 origin-top -translate-x-1/2 rounded-full bg-linear-to-b from-sky-deep/70 to-transparent" />
          <div className="absolute bottom-6 left-1/2 h-4 w-4 -translate-x-1/2 rounded-full bg-sun shadow-[0_0_0_5px_rgb(247_164_64/0.3)]" />
        </div>
        <div className="relative rounded-full bg-white px-5 py-1.5 shadow-soft">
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
