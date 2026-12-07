import { mulberry32, randInt } from "./random.ts";
import type { Operator, PublicQuestion, Question } from "./types.ts";

/** Operators the generator picks from. The spec's sprint duel uses addition only. */
export const DEFAULT_OPERATORS: readonly Operator[] = ["+"];

/** Each index gets its own PRNG stream, so question N never depends on 0..N-1. */
const INDEX_STRIDE = 7919;

/**
 * Pure: same (seed, index, operators) -> same question, on any machine.
 * Every answer is a whole number.
 */
export function generateQuestion(
  seed: number,
  index: number,
  operators: readonly Operator[] = DEFAULT_OPERATORS,
): Question {
  const rand = mulberry32(seed + index * INDEX_STRIDE);
  const operator = operators[Math.floor(rand() * operators.length)] ?? "+";

  let top: number;
  let bottom: number;
  switch (operator) {
    case "+":
      top = randInt(rand, 10, 99);
      bottom = randInt(rand, 10, 99);
      break;
    case "-": {
      const a = randInt(rand, 10, 99);
      const b = randInt(rand, 10, 99);
      [top, bottom] = a >= b ? [a, b] : [b, a]; // never negative
      break;
    }
    case "*":
      top = randInt(rand, 10, 99);
      bottom = randInt(rand, 2, 9);
      break;
    case "/": {
      bottom = randInt(rand, 2, 9);
      top = bottom * randInt(rand, 2, 12); // divides exactly
      break;
    }
  }

  return {
    id: `${seed}-${index}`,
    index,
    seed,
    topOperand: top,
    bottomOperand: bottom,
    operator,
    answer: solve(top, bottom, operator),
  };
}

export function solve(top: number, bottom: number, operator: Operator): number {
  switch (operator) {
    case "+":
      return top + bottom;
    case "-":
      return top - bottom;
    case "*":
      return top * bottom;
    case "/":
      return top / bottom;
  }
}

/** Recomputes from the operands instead of trusting a stored answer. */
export function checkAnswer(question: Question, submitted: number): boolean {
  return solve(question.topOperand, question.bottomOperand, question.operator) === submitted;
}

export function toPublicQuestion({ answer: _answer, ...rest }: Question): PublicQuestion {
  return rest;
}

/**
 * In-memory question cache per seed. Questions are generated on demand
 * (the next one only once the current one is answered) and kept until the
 * seed is deleted. Use `QuestionManager.getInstance()`.
 */
export class QuestionManager {
  private static instance: QuestionManager | null = null;

  private readonly bySeed = new Map<number, Map<number, Question>>();

  private constructor(private readonly operators: readonly Operator[] = DEFAULT_OPERATORS) {}

  static getInstance(): QuestionManager {
    if (!QuestionManager.instance) QuestionManager.instance = new QuestionManager();
    return QuestionManager.instance;
  }

  /** Question `index` for `seed`, generated and cached on first use. */
  getQuestion(seed: number, index: number): Question {
    let questions = this.bySeed.get(seed);
    if (!questions) {
      questions = new Map();
      this.bySeed.set(seed, questions);
    }
    let question = questions.get(index);
    if (!question) {
      question = generateQuestion(seed, index, this.operators);
      questions.set(index, question);
    }
    return question;
  }

  /** The question after `currentIndex`. */
  getNextQuestion(seed: number, currentIndex: number): Question {
    return this.getQuestion(seed, currentIndex + 1);
  }

  /** Every question generated so far for `seed`, in index order. */
  getQuestionsBySeed(seed: number): Question[] {
    const questions = this.bySeed.get(seed);
    return questions ? [...questions.values()].sort((a, b) => a.index - b.index) : [];
  }

  hasSeed(seed: number): boolean {
    return this.bySeed.has(seed);
  }

  deleteSeed(seed: number): boolean {
    return this.bySeed.delete(seed);
  }

  /** Test helper. */
  clear(): void {
    this.bySeed.clear();
  }
}
