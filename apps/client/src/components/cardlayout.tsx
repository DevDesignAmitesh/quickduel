import { CardLayoutProps } from "@/lib/types";
import { RatingsGrid } from "./ratingsgrid";
import { ChallengComp } from "./challengedata";
import { DownloadComp } from "./download";

export const CardLayout = ({ label, icon, type }: CardLayoutProps) => {
  return (
    <div
      className={`flex h-fit w-full flex-col rounded-xl border border-neutral-700 p-4
    ${type === "download" ? "col-span-1" : ""}
    `}
    >
      <div className="flex w-full items-center justify-between pb-4">
        <p className="font-nuni text-xs font-bold tracking-wider text-neutral-500 uppercase">
          {label}
        </p>
        {icon}
      </div>

      {type === "rating" && <RatingsGrid />}

      {type === "challenge" && <ChallengComp />}

      {type === "download" && <DownloadComp />}
    </div>
  );
};
