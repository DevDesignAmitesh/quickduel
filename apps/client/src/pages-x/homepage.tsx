import { Games } from "@/components/games";
import { LivePlayers } from "@/components/liveplayers";
import type { Games as Game, User } from "@/lib/types";

const HomePage = ({
  livePlayers,
  games,
}: {
  livePlayers: User[];
  games: Game[];
}) => {
  return (
    <div className="h-full px-4 py-4 sm:px-6 lg:px-8">
      <LivePlayers players={livePlayers} />
      <Games games={games} />
    </div>
  );
};

export default HomePage;
