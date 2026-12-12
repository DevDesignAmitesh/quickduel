"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FiLogOut, FiUser } from "react-icons/fi";
import { MdOutlineKeyboardArrowDown } from "react-icons/md";
import { useAuth } from "@/providers/auth-provider";
import { Avatar } from "./avatar";

export const ProfilePopup = ({ username, rating }: { username: string; rating: number }) => {
  const [open, setOpen] = useState(false);
  const { logout } = useAuth();
  const router = useRouter();

  const handleLogout = () => {
    logout();
    router.replace("/");
  };

  return (
    <div className="relative" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex cursor-pointer items-center gap-2.5 rounded-full p-1 pr-3 transition hover:bg-white"
      >
        <Avatar name={username} size="sm" />
        <span className="flex flex-col items-start leading-tight">
          <span className="text-sm font-semibold">{username}</span>
          <span className="text-xs text-ink/60 tabular-nums">{rating}</span>
        </span>
        <MdOutlineKeyboardArrowDown className={`text-ink/60 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute top-full right-0 z-50 w-48 pt-2">
          <div className="rounded-2xl border border-white bg-white/95 p-1.5 shadow-lift backdrop-blur-xl">
            <Link
              href={`/profile/${encodeURIComponent(username)}`}
              className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-semibold hover:bg-sky-50"
            >
              <FiUser /> My profile
            </Link>
            <button
              type="button"
              onClick={handleLogout}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-semibold hover:bg-rose/10 hover:text-[#b3264a]"
            >
              <FiLogOut /> Log out
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
