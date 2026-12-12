import type { ClientQuestion } from "@repo/validators";

/** The right answer, computed from the operands like a player would (no seed needed). */
export function solveQuestion(q: Pick<ClientQuestion, "topOperand" | "bottomOperand" | "operator">): number {
  switch (q.operator) {
    case "+":
      return q.topOperand + q.bottomOperand;
    case "-":
      return q.topOperand - q.bottomOperand;
    case "*":
      return q.topOperand * q.bottomOperand;
    case "/":
      return q.topOperand / q.bottomOperand;
  }
}

/** Right with probability `accuracy`, otherwise off by 1–3 (a plausible slip, never the right answer). */
export function chooseAnswer(q: ClientQuestion, accuracy: number, random: () => number = Math.random): number {
  const right = solveQuestion(q);
  if (random() < accuracy) return right;
  const off = 1 + Math.floor(random() * 3);
  return random() < 0.5 ? right + off : right - off;
}
