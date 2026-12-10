import { ReactElement } from "react";
import { IconType } from "react-icons";

export type popupType =
  | "play"
  | "download"
  | "login-action"
  | "signup-action";

export type CardLayoutProps = {
  label: string;
  icon?: ReactElement;
  type: "rating" | "challenge" | "download";
};

export type SideBarProps = {
  label: string;
  href: string;
  icon: IconType;
};

export type RatingCompProps = {
  src: string;
  label: string;
  val: string;
};

export type User = {
  id: string;
  username: string;
};

export type CurrentUser = {
  username: string;
  rating: number;
};

export type FriendRequestStatus = "ACCEPTED" | "PENDING" | "IGNORED";

export type Friend = {
  otherName: string;
  otherId: string;
  status: FriendRequestStatus;
  canAccept: boolean;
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
