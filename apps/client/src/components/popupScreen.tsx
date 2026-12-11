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
    <div onClick={onClose} className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 px-4">
      <form
        onSubmit={submit}
        noValidate
        onClick={(e) => e.stopPropagation()}
        className="relative flex w-full max-w-md flex-col gap-5 rounded-brut-lg border-[3px] border-ink bg-paper p-6 shadow-brut-lg sm:p-8"
      >
        <button type="button" onClick={onClose} aria-label="Close" className="absolute top-4 right-4 cursor-pointer">
          <IoClose size={24} />
        </button>

        <div>
          <h2 className="font-display text-3xl">{isLogin ? "Welcome back" : "Create account"}</h2>
          <p className="mt-1 text-sm text-ink/70">{isLogin ? "Sign in to keep playing." : "Pick a password and start a duel."}</p>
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
          <p role="alert" className="rounded-brut-sm border-2 border-ink bg-brand-pink/30 px-3 py-2 text-sm font-medium">
            {error}
          </p>
        )}

        <Button type="submit" disabled={submitting} className="w-full">
          {submitting ? "Please wait…" : isLogin ? "Sign in" : "Create account"}
        </Button>

        <button type="button" onClick={switchMode} className="cursor-pointer text-sm font-medium underline-offset-4 hover:underline">
          {isLogin ? "New here? Create an account" : "Already have an account? Sign in"}
        </button>
      </form>
    </div>
  );
};
