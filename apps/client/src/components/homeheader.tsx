"use client";

import { headerRating } from "@/lib/display";
import { useAuth } from "@/providers/auth-provider";
import { Logo } from "./logo";
import { ProfilePopup } from "./profilepopup";

export const HomeHeader = () => {
  const { user, myProfile } = useAuth();

  return (
    <header className="sticky top-0 z-30 px-3 pt-3 md:px-4">
      <div className="glass flex w-full items-center justify-between rounded-full py-2 pr-2 pl-5">
        <Logo />
        {user && <ProfilePopup username={user.username} rating={headerRating(myProfile?.ratings ?? [])} />}
      </div>
    </header>
  );
};
