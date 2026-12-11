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
    className={`flex w-full items-center gap-3 rounded-brut border-[3px] border-ink bg-paper px-4 transition-shadow focus-within:shadow-brut-sm ${
      big ? "h-16" : "h-12"
    } ${disabled ? "opacity-60" : ""}`}
  >
    {icon && <span className="flex items-center text-ink/60">{icon}</span>}
    <input
      autoFocus={autoFocus && !disabled}
      disabled={disabled}
      type={type}
      value={value}
      inputMode={inputMode}
      onChange={onChange}
      placeholder={placeholder}
      aria-label={rest["aria-label"] ?? placeholder}
      className={`min-w-0 flex-1 bg-transparent font-medium outline-none placeholder:text-ink/40 disabled:cursor-not-allowed ${
        big ? "text-center font-mono text-2xl" : "text-[15px]"
      }`}
    />
  </label>
);
