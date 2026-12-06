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

export type Games = {
  id: number;
  title: string;
  subtitle: string;
  bgColor: string;
  image: string;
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

export type RecentGame = {
  id: string;
  name: string;
  oppCorrectAnswer: number;
  meCorrectAnswer: number;
};

export type Profile = {
  username: string;
  email: string;
  friendCount: number;
  status?: FriendRequestStatus;
  games: RecentGame[];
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
};
