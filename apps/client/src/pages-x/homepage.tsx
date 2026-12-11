"use client";

import { Games } from "@/components/games";
import { LivePlayers } from "@/components/liveplayers";
import { useApi } from "@/hooks/useApi";
import { metaApi } from "@/lib/api/endpoints";

const HomePage = () => {
  const { data: gameModes, error, loading, reload } = useApi(metaApi.gameModes, []);

  return (
    <div>
      <LivePlayers />
      <Games gameModes={gameModes ?? []} loading={loading} error={error?.message} onRetry={reload} />
    </div>
  );
};

export default HomePage;
