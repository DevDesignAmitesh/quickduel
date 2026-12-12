import type { ReactNode } from "react";

interface InputProps {
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  placeholder?: string;
  icon?: ReactNode;
  type?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  "aria-label"?: string;
  /** larger text, for the in-game answer box */
  big?: boolean;
}

export const Input = ({ value, onChange, placeholder, icon, type = "text", autoFocus, disabled, inputMode, big, ...rest }: InputProps) => (
  <label
    className={`flex w-full items-center gap-3 rounded-2xl border border-ink/10 bg-white/90 px-4 shadow-[inset_0_1px_2px_rgb(18_38_58/0.06)] transition focus-within:border-sky focus-within:ring-4 focus-within:ring-sky/25 ${
      big ? "h-16" : "h-12"
    } ${disabled ? "opacity-60" : ""}`}
  >
    {icon && <span className="flex items-center text-ink/45">{icon}</span>}
    <input
      autoFocus={autoFocus && !disabled}
      disabled={disabled}
      type={type}
      value={value}
      inputMode={inputMode}
      onChange={onChange}
      placeholder={placeholder}
      aria-label={rest["aria-label"] ?? placeholder}
      className={`min-w-0 flex-1 bg-transparent outline-none placeholder:text-ink/35 disabled:cursor-not-allowed ${
        big ? "text-center font-mono text-2xl font-semibold" : "text-[15px]"
      }`}
    />
  </label>
);
