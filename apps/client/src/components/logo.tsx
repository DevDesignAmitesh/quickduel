"use client";

import Link from "next/link";
import { useAuth } from "@/providers/auth-provider";

/** "Games" wordmark; links to the dashboard when signed in, else the landing page. */
export const Logo = ({ size = "md", link = true }: { size?: "md" | "lg"; link?: boolean }) => {
  const { status } = useAuth();
  const mark = (
    <span className={`font-display tracking-tight ${size === "lg" ? "text-4xl sm:text-5xl" : "text-2xl"}`}>
      <span className="marker">Games</span>
    </span>
  );
  if (!link) return mark;
  return (
    <Link href={status === "authenticated" ? "/home" : "/"} aria-label="Games home">
      {mark}
    </Link>
  );
};
