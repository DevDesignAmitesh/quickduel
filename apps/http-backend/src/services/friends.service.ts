import { CacheManager, cacheKeys, cacheTtl } from "@repo/redis";
import type { RespondFriendRequestInput } from "@repo/validators";
import { HttpError } from "../lib/http-error.ts";
import { followRepo } from "../repos/follow.repo.ts";
import { userRepo } from "../repos/user.repo.ts";

const SEARCH_LIMIT = 20;
const cache = CacheManager.getInstance();

export const friendsService = {
  async sendRequest(userId: string, sendTo: string) {
    if (userId === sendTo) throw new HttpError(400, "cannot send a request to yourself");
    if (!(await userRepo.existsById(sendTo))) throw new HttpError(404, "user not found");

    if (await followRepo.findBetween(userId, sendTo)) {
      throw new HttpError(403, "request already exists");
    }

    await followRepo.create(userId, sendTo);
  },

  async respondToRequest(userId: string, { sentBy, status }: RespondFriendRequestInput) {
    const request = await followRepo.findPending(sentBy, userId);
    if (!request) throw new HttpError(404, "no request found to accept/reject");

    await followRepo.updateStatus(sentBy, userId, status);

    // Friend count is part of the cached profile.
    if (status === "ACCEPTED") await cache.del(cacheKeys.profile(userId), cacheKeys.profile(sentBy));
  },

  /** The user's friends (either direction) and the requests waiting for their answer. */
  async list(userId: string) {
    const [accepted, incoming] = await Promise.all([
      followRepo.listAccepted(userId),
      followRepo.listIncomingPending(userId),
    ]);
    return {
      friends: accepted.map((f) => ({
        ...(f.sender.id === userId ? f.receiver : f.sender),
        since: f.createdAt,
      })),
      incoming: incoming.map((r) => ({ ...r.sender, sentAt: r.createdAt })),
    };
  },

  /** Cached per query (shared by all users); the caller is filtered out afterwards. */
  async search(userId: string, query: string) {
    const users = await cache.remember(cacheKeys.userSearch(query), cacheTtl.userSearch, () =>
      userRepo.searchByUsername(query, SEARCH_LIMIT + 1),
    );
    return users.filter((u) => u.id !== userId).slice(0, SEARCH_LIMIT);
  },
};
