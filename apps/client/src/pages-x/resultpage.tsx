import { ResultCard } from "@/components/resultcard";
import type { PlayerResult } from "@/lib/types";

const toCard = (r: PlayerResult) => ({ ...r, score: r.correct });

const ResultPage = ({
  me,
  opponent,
  playAgainHref,
}: {
  me: PlayerResult;
  opponent: PlayerResult;
  playAgainHref?: string;
}) => {
  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-neutral-900 px-4 py-6">
      <ResultCard me={toCard(me)} opponent={toCard(opponent)} playAgainHref={playAgainHref} />
    </div>
  );
};

export default ResultPage;
