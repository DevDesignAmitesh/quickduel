import Link from "next/link";
import type { ReactNode } from "react";

type Variant = "primary" | "secondary" | "ink";
type Size = "sm" | "md";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-brand-yellow text-ink",
  secondary: "bg-paper text-ink",
  ink: "bg-ink text-cream",
};

const SIZES: Record<Size, string> = {
  sm: "h-9 px-3 text-sm",
  md: "h-12 px-6 text-[15px]",
};

/** Shared look for buttons and button-styled links. */
export const buttonClass = (variant: Variant = "primary", size: Size = "md", extra = "") =>
  `inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-brut border-[3px] border-ink font-bold tracking-tight shadow-brut-sm cursor-pointer transition-all duration-150 ease-out hover:-translate-x-0.5 hover:-translate-y-0.5 hover:shadow-brut active:translate-x-0.5 active:translate-y-0.5 active:shadow-none disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-yellow ${VARIANTS[variant]} ${SIZES[size]} ${extra}`;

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
