"use client";

import { headerRating } from "@/lib/display";
import { useAuth } from "@/providers/auth-provider";
import { Logo } from "./logo";
import { ProfilePopup } from "./profilepopup";

export const HomeHeader = () => {
  const { user, myProfile } = useAuth();

  return (
    <header className="sticky top-0 z-30 flex w-full shrink-0 items-center justify-between border-b border-neutral-700 bg-neutral-900/95 px-4 py-3 backdrop-blur md:px-6">
      <Logo type="header" />
      {user && <ProfilePopup username={user.username} rating={headerRating(myProfile?.ratings ?? [])} />}
    </header>
  );
};
