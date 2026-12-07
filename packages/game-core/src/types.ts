export type Operator = "+" | "-" | "*" | "/";

export type Question = {
  id: string; // `${seed}-${index}`
  index: number;
  seed: number;
  topOperand: number;
  bottomOperand: number;
  operator: Operator;
  answer: number;
};

/** What a client may see: everything but the answer. */
export type PublicQuestion = Omit<Question, "answer">;

export type RoomStatus = "LIVE" | "ENDED";

export type Player = {
  userId: string;
  qIndex: number; // question the player is on now (0, 1, 2, …)
  qStartedAt: number; // when that question was sent, ms (for the too-fast check)
  attempts: number; // wrong tries on the current question
  correct: number;
  wrong: number;
  connected: boolean;
  totalAttempts: number; // every submission, right or wrong
  sumAnswerMs: number; // total time spent on correctly answered questions
  fastestAnswerMs: number; // starts at Infinity (serializes to null in JSON)
};

export type Room = {
  id: string; // game id
  seed: number;
  endAt: number; // absolute end time, ms
  status: RoomStatus;
  players: Record<string, Player>;
};

export type CreateRoomInput = {
  id: string;
  durationMs: number;
  seed?: number; // defaults to gameIdToSeed(id)
  now?: number;
};

export type RoomUpdate = Partial<Pick<Room, "endAt" | "status">>;

export type Score = Pick<
  Player,
  "userId" | "correct" | "wrong" | "totalAttempts" | "sumAnswerMs" | "fastestAnswerMs" | "connected"
> & {
  averageAnswerMs: number | null; // over correct answers
};

export type Timer = {
  endAt: number;
  remainingMs: number; // whole game, 0 once over
  questionElapsedMs: number | null; // on the player's current question; null without a user
};

export type JoinResult =
  | { ok: true; player: Player; question: PublicQuestion; rejoined: boolean }
  | { ok: false; reason: "ROOM_NOT_FOUND" | "GAME_ENDED" | "ROOM_FULL" };

export type SubmitResult =
  | { ok: true; correct: true; next: PublicQuestion; score: Score }
  | { ok: true; correct: false; attempts: number; score: Score }
  | { ok: false; reason: "ROOM_NOT_FOUND" | "NOT_IN_ROOM" | "GAME_ENDED" | "TOO_FAST" };

export type Standings = {
  ranking: Score[]; // best first
  winnerId: string | null; // null on a draw
};
