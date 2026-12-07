"use client";

import { LoadingScreen } from "@/components/loadingScreen";
import { useApi } from "@/hooks/useApi";
import { friendsApi, profileApi } from "@/lib/api/endpoints";
import type { GameOutcome, Profile } from "@/lib/api/types";
import { gameModeDisplay } from "@/lib/display";
import { useAuth } from "@/providers/auth-provider";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { BsThreeDotsVertical } from "react-icons/bs";
import { FaArrowLeft } from "react-icons/fa";
import { MdPersonAddAlt1 } from "react-icons/md";

type FriendAction = { label: string; onClick?: () => Promise<unknown> };

/** What the friend button says and does, from the viewer's side. */
function friendAction(profile: Profile): FriendAction {
  const f = profile.friendship;
  if (profile.isMe) return { label: "ADD MORE FRIENDS" };
  if (!f) return { label: "SEND FRIEND REQUEST", onClick: () => friendsApi.sendRequest(profile.id) };
  if (f.status === "ACCEPTED") return { label: "ALREADY FRIENDS" };
  if (f.status === "REJECTED") return { label: f.sentByMe ? "REQUEST DECLINED" : "YOU DECLINED" };
  if (f.sentByMe) return { label: "REQUEST SENT" };
  return { label: "ACCEPT FRIEND REQUEST", onClick: () => friendsApi.respond(profile.id, "ACCEPTED") };
}

const outcomeStyle: Record<GameOutcome, string> = {
  WIN: "border-green-500 text-green-400",
  LOSS: "border-red-500 text-red-400",
  DRAW: "border-neutral-500 text-neutral-300",
};

const ProfilePage = ({ username }: { username: string }) => {
  const router = useRouter();
  const { user, refreshProfile } = useAuth();
  const { data: profile, error, loading, reload } = useApi(() => profileApi.get(username), [username]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (loading && !profile) return <LoadingScreen />;

  if (error || !profile) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-4 py-20 font-nuni text-neutral-300">
        <p className="text-lg font-bold">{error?.status === 404 ? "No player with that username" : error?.message}</p>
        <button onClick={() => router.back()} className="cursor-pointer text-sm text-[#A9F99E] hover:underline">
          Go back
        </button>
      </div>
    );
  }

  const { username: userName, friendsCount: friendCount, isMe, stats } = profile;
  const email = isMe ? user?.email : undefined; // the API never exposes other players' emails
  const games = profile.recentGames.slice(0, 5);
  const action = friendAction(profile);

  const runAction = async () => {
    if (!action.onClick || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await action.onClick();
      reload();
      refreshProfile(); // my friend count may have changed
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full w-full px-4 py-4 sm:px-6 lg:px-10">
      <div className="mx-auto w-full max-w-4xl">
        <div className="w-full h-fit rounded-xl bg-neutral-800 pb-4">
          <div className="relative h-32 w-full rounded-t-xl sm:h-40">
            <Image
              src="/profile-bg.png"
              alt="My Profile"
              fill
              unoptimized
              className="rounded-t-xl"
            />
            <p
              className="absolute top-1/2 left-1/2 text-3xl font-bebas font-bold tracking-wide sm:text-4xl
              -translate-x-1/2 -translate-y-1/2"
            >
              ROOKIE
            </p>

            <div className="w-full flex justify-between items-center p-2 absolute">
              {/* buttons */}
              <div
                onClick={() => router.back()}
                className="relative inline-block w-auto"
              >
                <button
                  aria-label="Back"
                  className="relative z-10 w-full
                  flex items-center justify-between gap-3
                  p-3
                  rounded-xl cursor-pointer
                  bg-neutral-900 border border-neutral-500
                  text-neutral-50 font-bold font-nuni
                  text-xs
                  transition-all active:translate-y-0.5"
                >
                  {/* Left Icon */}
                  <span className="flex items-center">
                    <FaArrowLeft />
                  </span>
                </button>

                {/* Band */}
                <div
                  className="absolute left-0 right-0
                  -bottom-1
                  h-4 sm:h-5
                  bg-neutral-500
                  rounded-full"
                />
              </div>

              <div
                // onClick={() => router.back()}
                className="relative inline-block w-auto"
              >
                <button
                  className="relative z-10 w-full
                  flex items-center justify-between gap-3
                  p-3
                  rounded-xl cursor-pointer
                  bg-neutral-900 border border-neutral-500
                  text-neutral-50 font-bold font-nuni
                  text-xs
                  transition-all active:translate-y-0.5"
                >
                  {/* Left Icon */}
                  <span className="flex items-center">
                    <BsThreeDotsVertical />
                  </span>
                </button>

                {/* Band */}
                <div
                  className="absolute left-0 right-0
                  -bottom-1
                  h-4 sm:h-5
                  bg-neutral-500
                  rounded-full"
                />
              </div>
            </div>

            <div className="absolute bottom-[-22%] left-4 z-20 flex h-16 w-16 items-center justify-center rounded-full border-4 border-neutral-800 bg-purple-700 font-nuni text-2xl font-semibold text-neutral-50 sm:left-5 sm:h-20 sm:w-20 sm:text-3xl">
              {userName.charAt(0).toUpperCase()}
            </div>
          </div>

          <div className="mt-8 flex w-full flex-col px-4 sm:mt-10">
            <h3 className="w-full text-left text-lg font-extrabold font-nuni text-neutral-50">
              {userName}
            </h3>
            {email && (
              <p className="w-full text-left text-sm font-nuni text-neutral-500">
                {email}
              </p>
            )}
            <p className="w-full text-left text-xs font-nuni text-neutral-500">
              Joined {new Date(profile.joinedAt).toLocaleDateString()}
            </p>
            <Link
              href={"/friends"}
              className="text-left hover:underline text-sm font-medium mt-4 font-nuni text-[#A9F99E]"
            >
              <span className="font-bold">{friendCount}</span> Friends
            </Link>

            <div className="mt-4 grid grid-cols-4 gap-2 font-nuni sm:max-w-md">
              {[
                ["Played", stats.played],
                ["Wins", stats.wins],
                ["Losses", stats.losses],
                ["Draws", stats.draws],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg bg-neutral-900/60 px-2 py-2 text-center">
                  <p className="text-lg font-black text-neutral-50">{value}</p>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-500">{label}</p>
                </div>
              ))}
            </div>

            <div className="relative mt-8 inline-block w-full sm:w-fit">
              <button
                type="button"
                onClick={isMe ? () => router.push("/settings") : runAction}
                disabled={busy || (!isMe && !action.onClick)}
                className="relative z-10 w-full disabled:cursor-default disabled:opacity-70
                  flex items-center justify-between gap-3
                  px-5 py-2
                  rounded-xl cursor-pointer
                  bg-neutral-900 border border-neutral-500
                  text-neutral-50 font-bold font-nuni
                  text-xs
                  transition-all active:translate-y-0.5"
              >
                {/* Left Icon */}
                <span className="flex items-center text-[#A9F99E]">
                  <MdPersonAddAlt1 size={20} />
                </span>

                {/* Label */}
                <span className="flex-1 text-center font-bold text-[#A9F99E]">
                  {busy ? "PLEASE WAIT..." : action.label}
                </span>
              </button>

              {/* Band */}
              <div
                className="absolute left-0 right-0
                  -bottom-1
                  h-4 sm:h-5
                  bg-neutral-500
                  rounded-full"
              />
            </div>
            {actionError && <p className="mt-3 font-nuni text-sm text-red-400">{actionError}</p>}
          </div>
        </div>
        {/* LAST 5 GAMES */}
        <div className="mt-10 pb-6">
          <h3 className="text-lg font-bold text-neutral-200 mb-4">
            {games.length ? `Last ${games.length} Games` : "No games played yet"}
          </h3>

          <div className="flex flex-col gap-4">
            {/* GAME ITEM */}
            {games.map((game) => {
              const opponent = game.opponent?.username ?? "unknown";
              const initial = opponent.charAt(0).toUpperCase();

              return (
                <Link
                  href={`/game/${game.gameId}/result`}
                  key={game.gameId}
                  className="flex flex-col gap-3 rounded-xl border border-neutral-700 bg-neutral-900/60 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  {/* LEFT SIDE */}
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-neutral-700 flex items-center justify-center text-white font-semibold">
                      {initial}
                    </div>

                    <div className="flex flex-col">
                      <p className="text-sm font-medium text-neutral-200">
                        vs {opponent}
                      </p>
                      <p className="text-xs text-neutral-500">
                        {gameModeDisplay[game.mode]?.title ?? game.mode} · {new Date(game.endedAt).toLocaleDateString()}
                      </p>
                    </div>
                  </div>

                  {/* RIGHT SIDE: my score - opponent's score */}
                  <div className={`w-fit rounded-md border px-3 py-1 text-sm font-semibold ${outcomeStyle[game.me.outcome]}`}>
                    {game.me.outcome} · {game.me.correct} - {game.opponent?.correct ?? 0}
                  </div>
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ProfilePage;
