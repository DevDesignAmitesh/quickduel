"use client";

import { Games } from "@/components/games";
import { LivePlayers } from "@/components/liveplayers";
import { useApi } from "@/hooks/useApi";
import { metaApi } from "@/lib/api/endpoints";
import type { User } from "@/lib/types";

const HomePage = ({ livePlayers }: { livePlayers: User[] }) => {
  const { data: gameModes, error, loading, reload } = useApi(metaApi.gameModes, []);

  return (
    <div className="h-full px-4 py-4 sm:px-6 lg:px-8">
      <LivePlayers players={livePlayers} />
      <Games gameModes={gameModes ?? []} loading={loading} error={error?.message} onRetry={reload} />
    </div>
  );
};

export default HomePage;
