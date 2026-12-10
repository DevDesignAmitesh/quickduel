import { CurrentUser, Friend, User } from "./types";

export const mockCurrentUser: CurrentUser = {
  username: "rookie",
  rating: 896,
};

export const mockLivePlayers: User[] = [
  { id: "1", username: "alice" },
  { id: "2", username: "bob" },
  { id: "3", username: "charlie" },
  { id: "4", username: "dana" },
  { id: "5", username: "eve" },
];

export const mockFriends: Friend[] = [
  { otherId: "1", otherName: "alice", status: "ACCEPTED", canAccept: false },
  { otherId: "2", otherName: "bob", status: "PENDING", canAccept: true },
  { otherId: "3", otherName: "charlie", status: "PENDING", canAccept: false },
  { otherId: "4", otherName: "dana", status: "IGNORED", canAccept: false },
];
