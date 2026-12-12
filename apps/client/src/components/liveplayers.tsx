"use client";

import Link from "next/link";
import { useAuth } from "@/providers/auth-provider";
import { useRealtime } from "@/providers/realtime-provider";
import { Avatar } from "./avatar";

/** Who's online right now (a sample from the gateway); tap a player to open their profile. */
export const LivePlayers = () => {
  const { state } = useRealtime();
  const { user } = useAuth();
  const others = state.onlineUsers.filter((name) => name !== user?.username);

  return (
    <section>
      <p className="inline-flex items-center gap-2 rounded-full bg-white/70 px-3 py-1 text-xs font-semibold text-ink/80 shadow-soft">
        <span className={`h-2 w-2 rounded-full ${state.online === null ? "animate-pulse bg-sun" : "bg-grass shadow-[0_0_0_3px_rgb(124_201_67/0.3)]"}`} />
        {state.online === null ? "Connecting…" : `${state.online} online now`}
      </p>

      <div className="scrollbar-none mt-3 overflow-x-auto pb-2">
        {others.length === 0 ? (
          <p className="text-sm text-ink/60">{state.online === null ? "" : "Only you right now — start a game and someone will join."}</p>
        ) : (
          <ul className="flex min-w-max gap-4 pt-1 pl-1">
            {others.map((name) => (
              <li key={name}>
                <Link href={`/profile/${encodeURIComponent(name)}`} className="group flex w-16 flex-col items-center gap-1.5" title={`View ${name}'s profile`}>
                  <span className="relative transition-transform group-hover:-translate-y-0.5">
                    <Avatar name={name} />
                    <span className="absolute -top-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-white bg-grass" />
                  </span>
                  <span className="w-full truncate text-center text-xs font-semibold group-hover:underline">{name}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
};
