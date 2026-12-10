"use client";

import { Games } from "@/components/games";
import { LivePlayers } from "@/components/liveplayers";
import { useApi } from "@/hooks/useApi";
import { metaApi } from "@/lib/api/endpoints";
import type { User } from "@/lib/types";
import { useRealtime } from "@/providers/realtime-provider";

const HomePage = ({ livePlayers }: { livePlayers: User[] }) => {
  const { data: gameModes, error, loading, reload } = useApi(metaApi.gameModes, []);
  const { state } = useRealtime();

  return (
    <div className="h-full px-4 py-4 sm:px-6 lg:px-8">
      {state.online !== null && (
        <p className="flex items-center gap-2 font-nuni text-xs font-bold tracking-widest text-neutral-400 uppercase">
          <span className="h-2 w-2 rounded-full bg-green-500" />
          {state.online} online now
        </p>
      )}
      <LivePlayers players={livePlayers} />
      <Games gameModes={gameModes ?? []} loading={loading} error={error?.message} onRetry={reload} />
    </div>
  );
};

export default HomePage;
