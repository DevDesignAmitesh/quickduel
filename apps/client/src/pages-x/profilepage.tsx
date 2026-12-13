"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { FaArrowLeft } from "react-icons/fa";
import { Avatar } from "@/components/avatar";
import { Button, ButtonLink } from "@/components/buttons";
import { LoadingScreen } from "@/components/loadingScreen";
import { profileApi } from "@/lib/api/endpoints";
import type { GameOutcome, HistoryItem, Profile } from "@/lib/api/types";
import { gameModeDisplay } from "@/lib/display";
import { useAuth } from "@/providers/auth-provider";
import { useGetProfileQuery, useRespondFriendRequestMutation, useSendFriendRequestMutation } from "@/store/api";

type FriendAction = { label: string; onClick?: () => Promise<unknown> };
type FriendMutations = {
  send: (id: string) => Promise<unknown>;
  accept: (id: string) => Promise<unknown>;
};

/** What the friend button says and does, from the viewer's side (null on your own profile). */
function friendAction(profile: Profile, m: FriendMutations): FriendAction | null {
  const f = profile.friendship;
  if (profile.isMe) return null;
  if (!f) return { label: "Add friend", onClick: () => m.send(profile.id) };
  if (f.status === "ACCEPTED") return { label: "Friends ✓" };
  if (f.status === "REJECTED") return { label: f.sentByMe ? "Request declined" : "You declined" };
  if (f.sentByMe) return { label: "Request sent" };
  return { label: "Accept request", onClick: () => m.accept(profile.id) };
}

const outcomeStyle: Record<GameOutcome, string> = {
  WIN: "bg-grass/25 text-leaf",
  LOSS: "bg-rose/15 text-[#b3264a]",
  DRAW: "bg-sky-100 text-ink",
};

const ProfilePage = ({ username }: { username: string }) => {
  const router = useRouter();
  const { user } = useAuth();
  // Cached: revisiting a profile shows it instantly and revalidates in the background when stale.
  const { data: profile, error, isLoading: loading } = useGetProfileQuery(username);
  const [sendRequest] = useSendFriendRequestMutation();
  const [respondRequest] = useRespondFriendRequestMutation();
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Pages fetched with "Load more", appended after the profile's first page.
  const [older, setOlder] = useState<{ items: HistoryItem[]; nextCursor: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  // A (re)loaded profile brings a fresh first page: start the list over from it.
  useEffect(() => {
    setOlder(null);
    setMoreError(null);
  }, [profile]);

  if (loading && !profile) return <LoadingScreen />;

  if (error || !profile) {
    return (
      <div className="flex flex-col items-center gap-4 py-20 text-center">
        <p className="font-display text-4xl">{error && "status" in error && error.status === 404 ? "No player with that username" : error?.message}</p>
        <Button variant="secondary" onClick={() => router.back()}>
          Go back
        </Button>
      </div>
    );
  }

  const { isMe, stats } = profile;
  const email = isMe ? user?.email : undefined; // the API never exposes other players' emails
  const games = [...profile.recentGames, ...(older?.items ?? [])];
  const nextCursor = older ? older.nextCursor : profile.gamesNextCursor;

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await profileApi.games(profile.username, nextCursor);
      setOlder((prev) => ({ items: [...(prev?.items ?? []), ...page.items], nextCursor: page.nextCursor }));
    } catch (e) {
      setMoreError(e instanceof Error ? e.message : "Could not load more games");
    } finally {
      setLoadingMore(false);
    }
  };
  const action = friendAction(profile, {
    send: (id) => sendRequest(id).unwrap(),
    accept: (sentBy) => respondRequest({ sentBy, status: "ACCEPTED" }).unwrap(),
  });

  const runAction = async () => {
    if (!action?.onClick || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      // The mutation refetches this profile and mine (friend count) on success.
      await action.onClick();
    } catch (e) {
      setActionError((e as { message?: string }).message ?? "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <button onClick={() => router.back()} className="flex w-fit cursor-pointer items-center gap-2 rounded-full bg-white/70 px-4 py-2 text-sm font-semibold shadow-soft transition hover:bg-white">
        <FaArrowLeft /> Back
      </button>

      <section className="glass rounded-3xl p-6 sm:p-7">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <Avatar name={profile.username} size="lg" />
            <div className="min-w-0">
              <h1 className="truncate font-display text-5xl leading-tight">{profile.username}</h1>
              {email && <p className="text-sm text-ink/65">{email}</p>}
              <p className="text-xs text-ink/55">Joined {new Date(profile.joinedAt).toLocaleDateString()}</p>
              {isMe ? (
                <Link href="/friends" className="text-sm font-semibold underline-offset-4 hover:underline">
                  {profile.friendsCount} friends
                </Link>
              ) : (
                <p className="text-sm font-semibold">{profile.friendsCount} friends</p>
              )}
            </div>
          </div>

          {isMe ? (
            <ButtonLink href="/friends" variant="secondary" size="sm">
              Find friends
            </ButtonLink>
          ) : (
            action && (
              <Button size="sm" variant={action.onClick ? "primary" : "secondary"} onClick={runAction} disabled={busy || !action.onClick}>
                {busy ? "Please wait…" : action.label}
              </Button>
            )
          )}
        </div>
        {actionError && <p className="mt-3 text-sm font-medium">{actionError}</p>}

        <div className="mt-6 grid grid-cols-4 gap-2 sm:gap-3">
          {(
            [
              ["Played", stats.played, "bg-white/80"],
              ["Wins", stats.wins, "tint-grass"],
              ["Losses", stats.losses, "tint-rose"],
              ["Draws", stats.draws, "tint-sky"],
            ] as const
          ).map(([label, value, color]) => (
            <div key={label} className={`rounded-2xl px-2 py-4 text-center ${color}`}>
              <p className="font-display text-4xl leading-none tabular-nums">{value}</p>
              <p className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-ink/65">{label}</p>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-3 font-display text-3xl">{games.length ? "Recent games" : "No games played yet"}</h2>
        <ul className="flex flex-col gap-3">
          {games.map((game) => {
            const opponent = game.opponent?.username ?? "unknown";
            const delta = game.ratingDelta > 0 ? `+${game.ratingDelta}` : String(game.ratingDelta);
            return (
              <li key={game.gameId}>
                <Link
                  href={`/game/${game.gameId}/result`}
                  className="glass lift flex items-center justify-between gap-3 rounded-2xl px-4 py-3"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar name={opponent} size="sm" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">vs {opponent}</p>
                      <p className="text-xs text-ink/55">
                        {gameModeDisplay[game.mode]?.title ?? game.mode} · {new Date(game.endedAt).toLocaleDateString()}
                      </p>
                    </div>
                  </div>
                  <span className={`shrink-0 rounded-full px-3 py-1 text-xs font-semibold tabular-nums ${outcomeStyle[game.outcome]}`}>
                    {game.outcome} · {game.myScore}–{game.opponentScore} · {delta}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
        {nextCursor && (
          <div className="mt-4 flex flex-col items-center gap-2">
            <Button variant="secondary" size="sm" onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? "Loading…" : "Load more"}
            </Button>
            {moreError && <p className="text-sm font-medium">{moreError}</p>}
          </div>
        )}
      </section>
    </div>
  );
};

export default ProfilePage;
