"use client";

import Link from "next/link";
import { useAuth } from "@/providers/auth-provider";

/** "Games" wordmark; links to the dashboard when signed in, else the landing page. */
export const Logo = ({ size = "md", link = true }: { size?: "md" | "lg"; link?: boolean }) => {
  const { status } = useAuth();
  const mark = (
    <span className={`inline-flex items-center gap-2 font-display tracking-tight ${size === "lg" ? "text-5xl sm:text-6xl" : "text-3xl"}`}>
      <span className="h-[0.42em] w-[0.42em] rounded-full bg-sun shadow-[0_0_0_4px_rgb(247_164_64/0.25)]" aria-hidden />
      Games
    </span>
  );
  if (!link) return mark;
  return (
    <Link href={status === "authenticated" ? "/home" : "/"} aria-label="Games home">
      {mark}
    </Link>
  );
};
