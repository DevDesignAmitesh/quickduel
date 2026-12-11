const COLORS = ["bg-brand-yellow", "bg-brand-lime", "bg-brand-pink", "bg-brand-sky", "bg-brand-mint", "bg-brand-violet", "bg-brand-orange"];

/** Stable accent per name, so a player keeps their color everywhere. */
const colorFor = (name: string) => {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
};

const SIZES = { sm: "h-9 w-9 text-base", md: "h-12 w-12 text-xl", lg: "h-20 w-20 text-4xl" } as const;

export const Avatar = ({ name, size = "md" }: { name: string; size?: keyof typeof SIZES }) => (
  <span
    className={`grid shrink-0 place-items-center rounded-full border-[3px] border-ink font-display ${SIZES[size]} ${colorFor(name)}`}
    aria-hidden
  >
    {name.charAt(0).toUpperCase()}
  </span>
);
