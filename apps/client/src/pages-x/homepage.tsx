"use client";

import { Games } from "@/components/games";
import { LivePlayers } from "@/components/liveplayers";
import { useGetGameModesQuery } from "@/store/api";

const HomePage = () => {
  const { data: gameModes, error, isLoading: loading, refetch: reload } = useGetGameModesQuery();

  return (
    <div>
      <LivePlayers />
      <Games gameModes={gameModes ?? []} loading={loading} error={error?.message} onRetry={reload} />
    </div>
  );
};

export default HomePage;
