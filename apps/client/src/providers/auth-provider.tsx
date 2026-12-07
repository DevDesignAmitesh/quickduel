"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { setUnauthorizedHandler, tokenStore } from "@/lib/api/client";
import { authApi, profileApi } from "@/lib/api/endpoints";
import type { AuthUser, Profile } from "@/lib/api/types";

type AuthStatus = "loading" | "authenticated" | "guest";

type AuthContextValue = {
  status: AuthStatus;
  user: AuthUser | null;
  /** The signed-in user's own profile (ratings for the header and sidebar). */
  myProfile: Profile | null;
  login: (email: string, password: string) => Promise<void>;
  /** Creates the account, then signs in. */
  register: (email: string, password: string) => Promise<void>;
  logout: () => void;
  refreshProfile: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<AuthUser | null>(null);
  const [myProfile, setMyProfile] = useState<Profile | null>(null);

  const logout = useCallback(() => {
    tokenStore.clear();
    setUser(null);
    setMyProfile(null);
    setStatus("guest");
  }, []);

  /** Validates the stored token via whoami and loads the user's profile. */
  const loadSession = useCallback(async () => {
    if (!tokenStore.get()) {
      setStatus("guest");
      return;
    }
    try {
      const me = await authApi.whoami();
      setUser(me);
      setStatus("authenticated");
      setMyProfile(await profileApi.get(me.username).catch(() => null));
    } catch {
      logout();
    }
  }, [logout]);

  useEffect(() => {
    setUnauthorizedHandler(logout);
    // Deferred: the token lives in localStorage, readable only after mount.
    void Promise.resolve().then(loadSession);
    return () => setUnauthorizedHandler(null);
  }, [loadSession, logout]);

  const login = useCallback(
    async (email: string, password: string) => {
      const { token } = await authApi.login({ email, password });
      tokenStore.set(token);
      await loadSession();
    },
    [loadSession],
  );

  const register = useCallback(
    async (email: string, password: string) => {
      await authApi.register({ email, password });
      await login(email, password);
    },
    [login],
  );

  const refreshProfile = useCallback(async () => {
    if (user) setMyProfile(await profileApi.get(user.username).catch(() => null));
  }, [user]);

  return (
    <AuthContext.Provider value={{ status, user, myProfile, login, register, logout, refreshProfile }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
