"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/buttons";
import { LoadingScreen } from "@/components/loadingScreen";
import { AuthModal } from "@/components/popupScreen";
import type { AuthMode } from "@/lib/types";
import { safeRedirect } from "@/lib/redirect";
import { useAuth } from "@/providers/auth-provider";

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

  // Checking the session, or signed in and on the way to the dashboard.
  if (status !== "guest") return <LoadingScreen />;

  return (
    <main className="hero">
      {/* Looping campus scene; the poster frame shows while it loads */}
      <video
        className="hero-video"
        autoPlay
        muted
        loop
        playsInline
        preload="auto"
        poster="/hero-poster.jpg"
        aria-hidden
        disablePictureInPicture
      >
        <source src="/hero.mp4" type="video/mp4" />
      </video>
      <div className="hero-sky-fade" aria-hidden />
      <div className="hero-dim" aria-hidden />

      <div className="hero-content">
        <h1 className="hero-title">
          Stop scrolling.
          <br />
          <em>Start playing.</em>
        </h1>
        <Button onClick={() => setMode("signup")} className="mt-[3.2vh]">
          Play now
        </Button>
      </div>

      {mode && (
        <AuthModal
          mode={mode}
          onClose={() => setMode(null)}
          onModeChange={setMode}
          onSuccess={() => router.replace(destination)}
        />
      )}
    </main>
  );
};

export default LandingPage;
