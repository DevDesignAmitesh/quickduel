you have to create a new package inside the package folder packages/game-code

- this will only support inmemory operations
- no I/O based tasks
- no import of redis/bullmq/database

just pure class based singeleton functions getting exported

and below are the required details like

- inmemory vairables
- types
- actions

inmemory states with actions

- games
  - create room
  - delete room
  - update room
  - get/get all rooms
  - get score (by users)
  - get timer (by users)
- questions
  - seed based question dataset
  - fetching on the basis of seed
  - deleteing seed
  - getting next questions (on the basis of seed and index)
- players
  - join a room
  - submiting an answer
  - leaving a room

types and some utility functions of inmemory states

type Room = {
id: string;
seed: number;
endAt: number; // absolute end time (ms)
status: "LIVE" | "ENDED";
players: {
[userId: string]: {
userId: string;
qIndex: number; // question the player is on now (0, 1, 2, …)
qStartedAt: number; // when that question was sent (for the too-fast check)
attempts: number; // wrong tries on the current question
correct: number;
wrong: number;
connected: boolean;
totalAttempts,
sumAnswerMs, // total time spent on correctly answered questions
fastestAnswerMs, // starts at Infinity
};
},
questions: {
[seed: string]: {
id: string
seed: string
topOperand: number
bottomOperand: number
operator: + | - | \* | /
answer: number
}
}
};

type Questions = {
id: string
topOperand: number
bottomOperand: number
operator: + | - | \* | /
answer: number
}

// for checking the answer we are gonna write something like this
if (topOperand + bottomOperand === answer_submit_by_user)

// for generating questions, we gonna use the below things

// this will return the same seed "4 digits" for a gameId
function gameIdToSeed(str, min, max) {
const hash = crypto.createHash("sha256").update(str).digest();
const rawInt = hash.readUInt32BE(0);
return min + (rawInt % (max - min + 1));
}

function mulberry32(seed: number) { // seedable PRNG: same seed → same numbers
return () => {
seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
}

// we will generate questions on demand and send it like when the user will submit the right answer of the question then only generating the next one (on the client or on the server thats what we should think)
export function getQuestion(seed: number, index: number) {
const rand = mulberry32(seed + index _ 7919); // each index gets its own stream
const a = 10 + Math.floor(rand() _ 90);
const b = 10 + Math.floor(rand() \* 90);
return { index, a, b, op: "+", answer: a + b };
}
