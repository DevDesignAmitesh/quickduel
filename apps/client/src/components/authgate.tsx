"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAuth } from "@/providers/auth-provider";
import { LoadingScreen } from "./loadingScreen";

/** Renders children only for signed-in users; guests go back to the landing page. */
export const AuthGate = ({ children }: { children: React.ReactNode }) => {
  const { status } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (status === "guest") router.replace("/");
  }, [status, router]);

  if (status !== "authenticated") return <LoadingScreen />;
  return <>{children}</>;
};
