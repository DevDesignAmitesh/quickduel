const COLORS = ["tint-sun", "tint-sky", "tint-violet", "tint-grass", "tint-rose"];

/** Stable accent per name, so a player keeps their color everywhere. */
const colorFor = (name: string) => {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
};

const SIZES = { sm: "h-9 w-9 text-lg", md: "h-12 w-12 text-2xl", lg: "h-20 w-20 text-4xl" } as const;

export const Avatar = ({ name, size = "md" }: { name: string; size?: keyof typeof SIZES }) => (
  <span
    className={`grid shrink-0 place-items-center rounded-full font-display text-ink ring-2 ring-white shadow-soft ${SIZES[size]} ${colorFor(name)}`}
    aria-hidden
  >
    {name.charAt(0).toUpperCase()}
  </span>
);
