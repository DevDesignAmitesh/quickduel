import { mockResultMe, mockResultOpponent } from "@/lib/mock";
import ResultPage from "@/pages-x/resultpage";

export default function result() {
  return <ResultPage me={mockResultMe} opponent={mockResultOpponent} />;
}
