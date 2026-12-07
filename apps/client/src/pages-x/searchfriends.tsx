"use client";

import { friendsApi } from "@/lib/api/endpoints";
import type { SearchUser } from "@/lib/api/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { FaArrowLeft, FaSearch } from "react-icons/fa";
import { IoClose } from "react-icons/io5";

const SEARCH_DELAY_MS = 300;

const SearchFriendsPage = () => {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchUser[]>([]);
  const [searched, setSearched] = useState(""); // query the results belong to
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const trimmed = query.trim().slice(0, 32);

  // Debounced: one request after the user stops typing.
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

  const getInitial = (name: string) => name.charAt(0).toUpperCase();

  return (
    <div className="flex h-full w-full items-start justify-center bg-neutral-900 px-4 py-4 sm:px-6">
      <div className="mx-auto h-full w-full max-w-2xl py-1">
        {/* HEADER */}
        <div className="mb-6 flex items-center gap-3">
          {/* button */}
          <div
            onClick={() => router.back()}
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

          {/* search bar */}
          <div className="flex flex-1 items-center gap-2 rounded-full border border-green-500 bg-neutral-800 px-4 py-2 min-w-0">
            <FaSearch className="text-neutral-400" />

            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search players by username..."
              autoFocus
              className="flex-1 bg-transparent outline-none text-white text-sm"
            />

            {query && (
              <button onClick={() => setQuery("")}>
                <IoClose className="text-white text-lg" />
              </button>
            )}
          </div>
        </div>

        {/* RESULTS */}
        <div className="flex flex-col gap-4">
          {visible.map((user) => (
            <Link
              href={`/profile/${user.username}`}
              key={user.id}
              className="flex items-center gap-4 rounded-xl p-2 font-nuni transition hover:bg-neutral-800"
            >
              {/* avatar */}
              <div className="w-10 h-10 rounded-full bg-neutral-700 flex items-center justify-center text-white text-sm">
                {getInitial(user.username)}
              </div>

              {/* name */}
              <p className="text-neutral-200 text-sm">{user.username}</p>
            </Link>
          ))}

          {/* states */}
          {error && <p className="text-red-400 text-sm text-center mt-10">{error}</p>}
          {loading && <p className="text-neutral-500 text-sm text-center mt-10">Searching...</p>}
          {!loading && !error && trimmed && searched === trimmed && visible.length === 0 && (
            <p className="text-neutral-500 text-sm text-center mt-10">
              No users found
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

export default SearchFriendsPage;
