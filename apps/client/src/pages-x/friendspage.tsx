"use client";

import type { Friend, FriendRequestStatus } from "@/lib/types";
import Link from "next/link";

const getInitial = (name: string) => name.charAt(0).toUpperCase();

const FriendsPage = ({
  friends,
  onRespond,
}: {
  friends: Friend[];
  onRespond?: (id: string, status: FriendRequestStatus) => void;
}) => {
  return (
    <div className="flex h-full w-full justify-center bg-neutral-900 px-4 py-4 sm:px-6 sm:py-6">
      <div className="flex w-full max-w-2xl flex-col gap-4">
        <h1 className="text-white text-xl font-semibold">Friends</h1>

        {friends.length === 0 && (
          <p className="text-neutral-400 text-sm w-full text-center mt-4">No friends yet</p>
        )}

        {friends.map((friend) => {
            return (
              <div
                key={friend.otherId}
                className="flex flex-col gap-3 rounded-xl bg-neutral-800 p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                {/* Left side */}
                <Link
                  href={`/profile/${friend.otherName}`}
                  className="flex items-center gap-4"
                >
                  <div className="w-10 h-10 rounded-full bg-neutral-700 flex items-center justify-center text-white text-sm">
                    {getInitial(friend.otherName)}
                  </div>

                  <div className="flex flex-col">
                    <p className="text-neutral-200 text-sm">
                      {friend.otherName}
                    </p>
                    <p className="text-xs text-neutral-400">{friend.status}</p>
                  </div>
                </Link>

                {/* Right side */}
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  {friend.status === "PENDING" && friend.canAccept && (
                    <>
                      <button
                        onClick={() => onRespond?.(friend.otherId, "ACCEPTED")}
                        className="px-3 py-1 text-xs bg-green-600 hover:bg-green-700 text-white rounded-md disabled:opacity-50"
                      >
                        Accept
                      </button>

                      <button
                        onClick={() => onRespond?.(friend.otherId, "IGNORED")}
                        className="px-3 py-1 text-xs bg-red-600 hover:bg-red-700 text-white rounded-md disabled:opacity-50"
                      >
                        Ignore
                      </button>
                    </>
                  )}

                  {friend.status === "ACCEPTED" && (
                    <span className="text-green-400 text-xs">Friends</span>
                  )}

                  {friend.status === "IGNORED" && (
                    <span className="text-red-400 text-xs">Ignored</span>
                  )}
                </div>
              </div>
            );
          })}
      </div>
    </div>
  );
};

export default FriendsPage;
