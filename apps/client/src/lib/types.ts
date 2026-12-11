import { IconType } from "react-icons";

export type AuthMode = "login" | "signup";

export type SideBarProps = {
  label: string;
  href: string;
  icon: IconType;
};

export type User = {
  id: string;
  username: string;
};

export type BodmasQuestion = {
  id: string;
  operation: "ADD" | "SUB" | "MUL" | "DIV";
  operand1: number;
  operand2: number;
};

export type GamePlayer = {
  username: string;
  rating: number;
  score: number;
};

export type PlayerResult = {
  name: string;
  correct: number;
  wrong: number;
  /** from GET /games/:id; null while the game hasn't been saved yet */
  outcome?: "WIN" | "LOSS" | "DRAW" | null;
  ratingBefore?: number;
  ratingAfter?: number | null;
};
