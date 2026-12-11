"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { FaSearch } from "react-icons/fa";
import { IoClose } from "react-icons/io5";
import { Avatar } from "@/components/avatar";
import { Button } from "@/components/buttons";
import { Input } from "@/components/inputs";
import { useApi } from "@/hooks/useApi";
import { friendsApi } from "@/lib/api/endpoints";
import type { SearchUser } from "@/lib/api/types";
import { useAuth } from "@/providers/auth-provider";

const SEARCH_DELAY_MS = 300;

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="rounded-brut-lg border-[3px] border-ink bg-paper p-4 shadow-brut sm:p-5">
    <h2 className="mb-3 font-mono text-xs font-bold uppercase tracking-widest">{title}</h2>
    {children}
  </section>
);

const PlayerRow = ({ user, children }: { user: SearchUser; children?: React.ReactNode }) => (
  <li className="flex items-center justify-between gap-3 py-2">
    <Link href={`/profile/${encodeURIComponent(user.username)}`} className="flex min-w-0 items-center gap-3 hover:underline">
      <Avatar name={user.username} size="sm" />
      <span className="truncate font-bold">{user.username}</span>
    </Link>
    {children}
  </li>
);

/** Debounced username search; results link to profiles. */
const PlayerSearch = () => {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchUser[]>([]);
  const [searched, setSearched] = useState(""); // the query the results belong to
  const [error, setError] = useState<string | null>(null);
  const trimmed = query.trim().slice(0, 32);

  useEffect(() => {
    if (!trimmed) return;
    let active = true;
    const timer = setTimeout(() => {
      friendsApi
        .search(trimmed)
        .then((users) => {
          if (!active) return;
          setResults(users);
          setSearched(trimmed);
          setError(null);
        })
        .catch((e) => active && setError(e instanceof Error ? e.message : "Search failed"));
    }, SEARCH_DELAY_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [trimmed]);

  const visible = trimmed ? results : [];
  const loading = Boolean(trimmed) && searched !== trimmed && !error;

  return (
    <Card title="Find players">
      <div className="relative">
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by username" icon={<FaSearch />} />
        {query && (
          <button onClick={() => setQuery("")} aria-label="Clear search" className="absolute top-1/2 right-3 -translate-y-1/2 cursor-pointer">
            <IoClose size={20} />
          </button>
        )}
      </div>
      {trimmed && (
        <ul className="mt-2 divide-y-2 divide-ink/10">
          {visible.map((u) => (
            <PlayerRow key={u.id} user={u} />
          ))}
          {error && <p className="py-2 text-sm">{error}</p>}
          {loading && <p className="py-2 text-sm text-ink/60">Searching…</p>}
          {!loading && !error && searched === trimmed && visible.length === 0 && <p className="py-2 text-sm text-ink/60">No players found</p>}
        </ul>
      )}
    </Card>
  );
};

const FriendsPage = () => {
  const { refreshProfile } = useAuth();
  const { data, error, loading, reload } = useApi(friendsApi.list, []);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const respond = async (sentBy: string, status: "ACCEPTED" | "REJECTED") => {
    setBusy(sentBy);
    setActionError(null);
    try {
      await friendsApi.respond(sentBy, status);
      reload();
      if (status === "ACCEPTED") void refreshProfile(); // friend count
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <h1 className="font-display text-3xl">Friends</h1>

      <PlayerSearch />

      {error && !data && (
        <p className="text-sm font-medium">
          {error.message}{" "}
          <button onClick={reload} className="cursor-pointer underline">
            Retry
          </button>
        </p>
      )}

      {!!data?.incoming.length && (
        <Card title={`Requests (${data.incoming.length})`}>
          <ul className="divide-y-2 divide-ink/10">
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
          <p className="text-sm text-ink/60">Loading…</p>
        ) : data?.friends.length ? (
          <ul className="divide-y-2 divide-ink/10">
            {data.friends.map((u) => (
              <PlayerRow key={u.id} user={u}>
                <span className="font-mono text-xs text-ink/60">since {new Date(u.since).toLocaleDateString()}</span>
              </PlayerRow>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink/60">No friends yet. Search for a player above and send a request from their profile.</p>
        )}
      </Card>
    </div>
  );
};

export default FriendsPage;
