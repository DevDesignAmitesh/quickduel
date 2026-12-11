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
        className="flex cursor-pointer items-center gap-2.5 rounded-brut border-2 border-transparent p-1.5 pr-2 hover:border-ink hover:bg-paper"
      >
        <Avatar name={username} size="sm" />
        <span className="flex flex-col items-start leading-tight">
          <span className="text-sm font-bold">{username}</span>
          <span className="font-mono text-xs text-ink/70">{rating}</span>
        </span>
        <MdOutlineKeyboardArrowDown className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute top-full right-0 z-50 w-48 pt-1">
          <div className="rounded-brut border-[3px] border-ink bg-paper p-1.5 shadow-brut">
            <Link
              href={`/profile/${encodeURIComponent(username)}`}
              className="flex items-center gap-2.5 rounded-brut-sm px-3 py-2 text-sm font-bold hover:bg-brand-yellow"
            >
              <FiUser /> My profile
            </Link>
            <button
              type="button"
              onClick={handleLogout}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-brut-sm px-3 py-2 text-sm font-bold hover:bg-brand-pink"
            >
              <FiLogOut /> Log out
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
