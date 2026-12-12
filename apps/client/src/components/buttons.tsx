import Link from "next/link";
import type { ReactNode } from "react";

type Variant = "primary" | "secondary" | "ink";
type Size = "sm" | "md";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-ink text-white shadow-[0_8px_24px_-6px_rgb(18_38_58/0.45)] hover:shadow-[0_14px_30px_-8px_rgb(18_38_58/0.5)]",
  secondary: "bg-white/80 text-ink border border-white shadow-soft backdrop-blur-md hover:bg-white",
  ink: "bg-sky text-ink shadow-soft hover:bg-sky-deep hover:text-white",
};

const SIZES: Record<Size, string> = {
  sm: "h-9 px-4 text-sm",
  md: "h-12 px-7 text-[15px]",
};

/** Shared look for buttons and button-styled links. */
export const buttonClass = (variant: Variant = "primary", size: Size = "md", extra = "") =>
  `inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-semibold tracking-tight cursor-pointer transition-all duration-200 ease-out hover:-translate-y-0.5 active:translate-y-0 disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-sky/60 ${VARIANTS[variant]} ${SIZES[size]} ${extra}`;

type ButtonProps = {
  children: ReactNode;
  onClick?: () => void;
  type?: "button" | "submit";
  disabled?: boolean;
  variant?: Variant;
  size?: Size;
  className?: string;
  "aria-label"?: string;
};

export const Button = ({ children, onClick, type = "button", disabled, variant, size, className, ...rest }: ButtonProps) => (
  <button type={type} onClick={onClick} disabled={disabled} className={buttonClass(variant, size, className)} {...rest}>
    {children}
  </button>
);

export const ButtonLink = ({
  href,
  children,
  variant,
  size,
  className,
}: {
  href: string;
  children: ReactNode;
  variant?: Variant;
  size?: Size;
  className?: string;
}) => (
  <Link href={href} className={buttonClass(variant, size, className)}>
    {children}
  </Link>
);
