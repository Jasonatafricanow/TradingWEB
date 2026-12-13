"use client";

import { createContext, useContext, useState, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { useI18n } from "@/contexts/i18n-context";
import { isSessionRejected } from "@/lib/session-check";

interface LocalUser {
  id: string
  email: string
  name?: string | null
}

interface AuthContextType {
  user: LocalUser | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signUp: (email: string, password: string, name?: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  getToken: () => string | null;
  setSession: (token: string, user: LocalUser) => void;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  signIn: async () => ({ error: null }),
  signUp: async () => ({ error: null }),
  signOut: async () => {},
  getToken: () => null,
  setSession: () => {},
});

const LEGACY_TOKEN_KEY = "tradingweb_auth_token";

/**
 * Web sessions are stored exclusively in an HttpOnly cookie (not localStorage)
 * so XSS cannot exfiltrate session JWTs. Kept as a compatibility hook returning
 * null in browsers (tests may still mock this for Bearer-header verification).
 */
export function getStoredToken(): string | null {
  return null
}

export function setStoredToken(_token: string) {
  clearStoredToken()
}

export function clearStoredToken() {
  if (typeof window === "undefined") return
  try {
    localStorage.removeItem(LEGACY_TOKEN_KEY)
  } catch {
    // ignore storage access errors in private browsing
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const [user, setUser] = useState<LocalUser | null>(null);
  const [loading, setLoading] = useState(true);

  // On mount, purge any legacy localStorage token and hydrate session via HttpOnly cookie.
  useEffect(() => {
    clearStoredToken()

    fetch("/api/auth/me", {
      credentials: "same-origin",
    })
      .then((res) => {
        if (!res.ok) {
          if (isSessionRejected(res.status)) setUser(null)
          return null
        }
        return res.json()
      })
      .then((json) => {
        setUser(json?.data || null)
      })
      .catch(() => {
        // Network error or request aborted by a reload/navigation.
      })
      .finally(() => setLoading(false))
  }, [])

  const signIn = useCallback(async (email: string, password: string) => {
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      })
      const json = await res.json()
      if (!res.ok) {
        return { error: json.error || "登录失败" }
      }
      clearStoredToken()
      setUser(json.data.user)
      return { error: null }
    } catch {
      return { error: "网络错误，请重试" }
    }
  }, [])

  const signUp = useCallback(async (email: string, password: string, name?: string) => {
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, ...(name ? { name } : {}) }),
      })
      const json = await res.json()
      if (!res.ok) {
        return { error: json.error || "注册失败" }
      }
      clearStoredToken()
      setUser(json.data.user)
      return { error: null }
    } catch {
      return { error: "网络错误，请重试" }
    }
  }, [])

  const signOut = useCallback(async () => {
    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error("logout rejected");
    } catch {
      // Revocation failed server-side, but this device must still sign out.
      toast.warning(t("auth.signout_local_only"));
    }
    clearStoredToken()
    setUser(null)
  }, [t])

  const getToken = useCallback(() => {
    return getStoredToken()
  }, [])

  const setSession = useCallback((_token: string, nextUser: LocalUser) => {
    clearStoredToken()
    setUser(nextUser)
  }, [])

  return (
    <AuthContext.Provider value={{ user, loading, signIn, signUp, signOut, getToken, setSession }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
