"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { loginUrl } from "@/lib/redirect";
import { useAuth } from "@/providers/auth-provider";
import { LoadingScreen } from "./loadingScreen";

/** Renders children only for signed-in users; guests go to the landing page and come back here after login. */
export const AuthGate = ({ children }: { children: React.ReactNode }) => {
  const { status } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (status !== "guest") return;
    const { pathname, search } = window.location;
    router.replace(loginUrl(pathname + search));
  }, [status, router]);

  if (status !== "authenticated") return <LoadingScreen />;
  return <>{children}</>;
};
