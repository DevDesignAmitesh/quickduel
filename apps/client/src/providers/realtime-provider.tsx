"use client";

import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { tokenStore } from "@/lib/api/client";
import { RealtimeClient, tokenHasUsername, type RealtimeState } from "@/lib/realtime/client";
import { useAuth } from "./auth-provider";

const RealtimeContext = createContext<RealtimeClient | null>(null);

/** Keeps the gateway socket open while the user is signed in. Use inside <AuthProvider>. */
export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => new RealtimeClient());
  const { status, logout } = useAuth();

  useEffect(() => {
    if (status !== "authenticated") {
      client.disconnect();
      return;
    }
    const token = tokenStore.get();
    if (!token) return;
    // Tokens from before the realtime gateway carry no username and are refused there.
    if (!tokenHasUsername(token)) {
      logout();
      return;
    }
    client.connect(token);
  }, [status, client, logout]);

  useEffect(() => () => client.disconnect(), [client]);

  return <RealtimeContext.Provider value={client}>{children}</RealtimeContext.Provider>;
}

/** The live connection state plus the client for actions (search, answer…). */
export function useRealtime(): { state: RealtimeState; client: RealtimeClient } {
  const client = useContext(RealtimeContext);
  if (!client) throw new Error("useRealtime must be used inside <RealtimeProvider>");
  const state = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getServerSnapshot);
  return { state, client };
}
