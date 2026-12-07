import { mockLivePlayers } from "@/lib/mock";
import HomePage from "@/pages-x/homepage";

export default function home() {
  return <HomePage livePlayers={mockLivePlayers} />;
}
