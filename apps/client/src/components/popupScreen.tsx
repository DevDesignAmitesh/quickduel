"use client";

import { Validator } from "@repo/validators";
import { useState } from "react";
import { FaLock } from "react-icons/fa";
import { IoClose } from "react-icons/io5";
import { MdOutlineMail } from "react-icons/md";
import type { AuthMode } from "@/lib/types";
import { useAuth } from "@/providers/auth-provider";
import { Button } from "./buttons";
import { Input } from "./inputs";

const validator = Validator.getInstance();

interface AuthModalProps {
  mode: AuthMode;
  onClose: () => void;
  onModeChange: (mode: AuthMode) => void;
  /** after a successful sign in / sign up */
  onSuccess: () => void;
}

export const AuthModal = ({ mode, onClose, onModeChange, onSuccess }: AuthModalProps) => {
  const { login, register } = useAuth();
  const [form, setForm] = useState({ email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const isLogin = mode === "login";

  const change = (key: keyof typeof form, value: string) => {
    setError(null);
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const switchMode = () => {
    setError(null);
    onModeChange(isLogin ? "signup" : "login");
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Same zod rules as the server, so most mistakes never leave the browser.
    const schema = isLogin ? validator.schemas.auth.login : validator.schemas.auth.register;
    const result = validator.validate(schema, form);
    if (!result.success) {
      setError(result.message);
      return;
    }
    setSubmitting(true);
    try {
      if (isLogin) await login(result.data.email, result.data.password);
      else await register(result.data.email, result.data.password);
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setSubmitting(false);
    }
  };

  return (
    <div onClick={onClose} className="fixed inset-0 z-50 flex items-center justify-center bg-ink/35 px-4 backdrop-blur-sm">
      <form
        onSubmit={submit}
        noValidate
        onClick={(e) => e.stopPropagation()}
        className="relative flex w-full max-w-md flex-col gap-5 rounded-3xl border border-white bg-white/90 p-7 text-left shadow-lift backdrop-blur-xl sm:p-9"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-4 right-4 grid h-9 w-9 cursor-pointer place-items-center rounded-full text-ink/60 transition hover:bg-sky-50 hover:text-ink"
        >
          <IoClose size={22} />
        </button>

        <div>
          <h2 className="font-display text-4xl leading-none">
            {isLogin ? (
              <>
                Welcome <em>back</em>
              </>
            ) : (
              <>
                Start <em>playing</em>
              </>
            )}
          </h2>
          <p className="mt-2 text-sm text-ink/65">{isLogin ? "Sign in to keep playing." : "Pick a password and start a duel."}</p>
        </div>

        <div className="flex flex-col gap-3">
          <Input
            value={form.email}
            onChange={(e) => change("email", e.target.value)}
            placeholder="Email"
            type="email"
            autoFocus
            disabled={submitting}
            icon={<MdOutlineMail size={20} />}
          />
          <Input
            value={form.password}
            onChange={(e) => change("password", e.target.value)}
            placeholder={isLogin ? "Password" : "Password (8+ characters)"}
            type="password"
            disabled={submitting}
            icon={<FaLock size={16} />}
          />
        </div>

        {error && (
          <p role="alert" className="rounded-2xl bg-rose/12 px-4 py-2.5 text-sm font-medium text-[#b3264a]">
            {error}
          </p>
        )}

        <Button type="submit" disabled={submitting} className="w-full">
          {submitting ? "Please wait…" : isLogin ? "Sign in" : "Create account"}
        </Button>

        <button type="button" onClick={switchMode} className="cursor-pointer text-sm font-medium text-ink/70 underline-offset-4 hover:text-ink hover:underline">
          {isLogin ? "New here? Create an account" : "Already have an account? Sign in"}
        </button>
      </form>
    </div>
  );
};
