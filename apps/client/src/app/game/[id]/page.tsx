import { mockGameMe, mockGameOpponent, mockQuestion } from "@/lib/mock";
import GamePage from "@/pages-x/gamepage";

export default function game() {
  return (
    <GamePage
      question={mockQuestion}
      me={mockGameMe}
      opponent={mockGameOpponent}
      secondsLeft={42}
      isTimeUp={false}
    />
  );
}
