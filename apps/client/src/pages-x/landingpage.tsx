"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/buttons";
import { Logo } from "@/components/logo";
import { AuthModal } from "@/components/popupScreen";
import type { AuthMode } from "@/lib/types";
import { safeRedirect } from "@/lib/redirect";
import { useAuth } from "@/providers/auth-provider";

const FEATURES = [
  {
    tag: "Live",
    color: "bg-brand-yellow",
    title: "1v1 in real time",
    text: "Get matched with someone at your level and race through the same questions.",
  },
  {
    tag: "Rated",
    color: "bg-brand-sky",
    title: "A rating for every mode",
    text: "Win to climb, lose to drop. Your rating shows how fast you really are.",
  },
  {
    tag: "Social",
    color: "bg-brand-mint",
    title: "See who's online",
    text: "Add friends, check their profiles, and look back at your recent games.",
  },
];

const LandingPage = () => {
  const router = useRouter();
  const params = useSearchParams();
  const redirectParam = params.get("redirect");
  const { status } = useAuth();
  // Coming back from a protected page: open the sign-in form straight away.
  const [mode, setMode] = useState<AuthMode | null>(redirectParam ? "login" : null);

  const destination = safeRedirect(redirectParam);

  // Already signed in: go straight to the dashboard (or where they were headed).
  useEffect(() => {
    if (status === "authenticated") router.replace(destination);
  }, [status, destination, router]);

  if (status !== "guest") return null;

  return (
    <div className="flex min-h-screen flex-col bg-grid">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-5 py-5">
        <Logo />
        <Button variant="secondary" size="sm" onClick={() => setMode("login")}>
          Sign in
        </Button>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center gap-16 px-5 py-12">
        <section className="flex flex-col items-start gap-6">
          <span className="inline-flex items-center gap-1.5 rounded-full border-2 border-ink bg-brand-lime px-3 py-1 text-xs font-bold uppercase tracking-wide">
            <span className="h-2 w-2 rounded-full border border-ink bg-ink" /> Real players, live
          </span>
          <h1 className="max-w-3xl font-display text-5xl leading-[1.05] sm:text-7xl">
            Math duels, <span className="marker">head to head.</span>
          </h1>
          <p className="max-w-xl text-lg text-ink/75">
            Sixty seconds, one opponent, as many answers as you can get right. Play in your browser — no download.
          </p>
          <div className="flex flex-wrap gap-4">
            <Button onClick={() => setMode("signup")}>Play now</Button>
            <Button variant="secondary" onClick={() => setMode("login")}>
              I have an account
            </Button>
          </div>
        </section>

        <section className="grid gap-5 sm:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="rounded-brut-lg border-[3px] border-ink bg-paper p-5 shadow-brut">
              <span
                className={`inline-block rounded-full border-2 border-ink px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide ${f.color}`}
              >
                {f.tag}
              </span>
              <h3 className="mt-3 font-display text-xl">{f.title}</h3>
              <p className="mt-1.5 text-sm text-ink/70">{f.text}</p>
            </div>
          ))}
        </section>
      </main>

      <footer className="border-t-[3px] border-ink bg-ink py-5 text-center font-mono text-xs text-cream/80">
        © {new Date().getFullYear()} Games
      </footer>

      {mode && (
        <AuthModal
          mode={mode}
          onClose={() => setMode(null)}
          onModeChange={setMode}
          onSuccess={() => router.replace(destination)}
        />
      )}
    </div>
  );
};

export default LandingPage;
