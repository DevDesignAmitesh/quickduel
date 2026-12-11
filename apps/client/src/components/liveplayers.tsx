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
      <p className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-widest">
        <span className="h-2.5 w-2.5 rounded-full border-2 border-ink bg-brand-lime" />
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
                    <span className="absolute -top-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-ink bg-brand-lime" />
                  </span>
                  <span className="w-full truncate text-center text-xs font-bold group-hover:underline">{name}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
};
