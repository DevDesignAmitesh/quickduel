"use client";

import { categoryRating, ratingCategories } from "@/lib/display";
import { useAuth } from "@/providers/auth-provider";
import { RatingComp } from "./ratingcomp";

export const RatingsGrid = () => {
  const { myProfile } = useAuth();
  const ratings = myProfile?.ratings ?? [];

  return (
    <div className="grid h-full w-full grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-2">
      {ratingCategories.map(({ category, label, image }) => (
        <RatingComp key={category} label={label} src={image} val={String(categoryRating(ratings, category))} />
      ))}
    </div>
  );
};
