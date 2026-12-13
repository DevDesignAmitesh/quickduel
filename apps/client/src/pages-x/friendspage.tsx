"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { FaSearch } from "react-icons/fa";
import { IoClose } from "react-icons/io5";
import { Avatar } from "@/components/avatar";
import { Button } from "@/components/buttons";
import { Input } from "@/components/inputs";
import type { SearchUser } from "@/lib/api/types";
import { useGetFriendsQuery, useRespondFriendRequestMutation, useSearchUsersQuery } from "@/store/api";

const SEARCH_DELAY_MS = 300;

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="glass rounded-3xl p-5 sm:p-6">
    <h2 className="mb-3 font-display text-2xl">{title}</h2>
    {children}
  </section>
);

const PlayerRow = ({ user, children }: { user: SearchUser; children?: React.ReactNode }) => (
  <li className="flex items-center justify-between gap-3 py-2">
    <Link href={`/profile/${encodeURIComponent(user.username)}`} className="flex min-w-0 items-center gap-3 hover:underline">
      <Avatar name={user.username} size="sm" />
      <span className="truncate font-semibold">{user.username}</span>
    </Link>
    {children}
  </li>
);

/** Debounced username search; results link to profiles. */
const PlayerSearch = () => {
  const [query, setQuery] = useState("");
  const trimmed = query.trim().slice(0, 32);
  const [debounced, setDebounced] = useState(trimmed);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(trimmed), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [trimmed]);

  // Cached per query: typing back to an earlier search shows its results instantly.
  const { currentData, error: searchError, isFetching } = useSearchUsersQuery(debounced, { skip: !debounced });
  const settled = debounced === trimmed;
  const error = settled && searchError ? searchError.message : null;
  const visible = settled ? (currentData ?? []) : [];
  const loading = Boolean(trimmed) && (!settled || isFetching) && !error;

  return (
    <Card title="Find players">
      <div className="relative">
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by username" icon={<FaSearch />} />
        {query && (
          <button onClick={() => setQuery("")} aria-label="Clear search" className="absolute top-1/2 right-3 -translate-y-1/2 cursor-pointer text-ink/70 hover:text-ink">
            <IoClose size={20} />
          </button>
        )}
      </div>
      {trimmed && (
        <ul className="mt-2 divide-y divide-ink/8">
          {visible.map((u) => (
            <PlayerRow key={u.id} user={u} />
          ))}
          {error && <p className="py-2 text-sm">{error}</p>}
          {loading && <p className="py-2 text-sm text-ink/75">Searching…</p>}
          {!loading && !error && currentData && visible.length === 0 && <p className="py-2 text-sm text-ink/75">No players found</p>}
        </ul>
      )}
    </Card>
  );
};

const FriendsPage = () => {
  const { data, error, isLoading: loading, refetch: reload } = useGetFriendsQuery();
  const [respondRequest] = useRespondFriendRequestMutation();
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const respond = async (sentBy: string, status: "ACCEPTED" | "REJECTED") => {
    setBusy(sentBy);
    setActionError(null);
    try {
      // Refetches the friends list and profiles (friend counts) on success.
      await respondRequest({ sentBy, status }).unwrap();
    } catch (e) {
      setActionError((e as { message?: string }).message ?? "Something went wrong");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <h1 className="font-display text-5xl leading-none">Friends</h1>

      <PlayerSearch />

      {error && !data && (
        <p className="text-sm font-medium">
          {error.message}{" "}
          <button onClick={reload} className="cursor-pointer underline underline-offset-4">
            Retry
          </button>
        </p>
      )}

      {!!data?.incoming.length && (
        <Card title={`Requests (${data.incoming.length})`}>
          <ul className="divide-y divide-ink/8">
            {data.incoming.map((u) => (
              <PlayerRow key={u.id} user={u}>
                <div className="flex shrink-0 gap-2">
                  <Button size="sm" disabled={busy === u.id} onClick={() => respond(u.id, "ACCEPTED")}>
                    Accept
                  </Button>
                  <Button size="sm" variant="secondary" disabled={busy === u.id} onClick={() => respond(u.id, "REJECTED")}>
                    Decline
                  </Button>
                </div>
              </PlayerRow>
            ))}
          </ul>
          {actionError && <p className="mt-2 text-sm font-medium">{actionError}</p>}
        </Card>
      )}

      <Card title={data ? `Your friends (${data.friends.length})` : "Your friends"}>
        {loading && !data ? (
          <p className="text-sm text-ink/75">Loading…</p>
        ) : data?.friends.length ? (
          <ul className="divide-y divide-ink/8">
            {data.friends.map((u) => (
              <PlayerRow key={u.id} user={u}>
                <span className="text-xs text-ink/75">since {new Date(u.since).toLocaleDateString()}</span>
              </PlayerRow>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink/75">No friends yet. Search for a player above and send a request from their profile.</p>
        )}
      </Card>
    </div>
  );
};

export default FriendsPage;
