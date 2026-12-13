import type { NextResponse } from "next/server";
import { parseExpirySeconds } from "@/lib/auth-local";
import { shouldTrustProxyHeaders } from "@/lib/rate-limit";

export const SESSION_COOKIE_NAME = "tradingweb_session";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export interface ExtractedSessionToken {
  token: string;
  source: "bearer" | "cookie";
}

function parseCookieHeader(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const segment of cookieHeader.split(";")) {
    const eqIndex = segment.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = segment.slice(0, eqIndex).trim();
    if (key !== SESSION_COOKIE_NAME) continue;
    const rawValue = segment.slice(eqIndex + 1).trim();
    if (!rawValue) return null;
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return null;
}

/**
 * Extract a session JWT from either the Authorization Bearer header (POS/API)
 * or the HttpOnly session cookie (Web).
 */
export function extractSessionToken(request: Request): ExtractedSessionToken | null {
  const authHeader = request.headers.get("authorization");
  const bearerMatch = authHeader?.match(/^Bearer\s+(.+)$/i);
  if (bearerMatch?.[1]) {
    const token = bearerMatch[1].trim();
    if (token) return { token, source: "bearer" };
  }

  const cookieToken = parseCookieHeader(request.headers.get("cookie"));
  if (cookieToken) {
    return { token: cookieToken, source: "cookie" };
  }

  return null;
}

function resolveExpectedHost(request: Request): string | null {
  if (shouldTrustProxyHeaders()) {
    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    if (forwardedHost) return forwardedHost.toLowerCase();
  }
  const hostHeader = request.headers.get("host")?.trim();
  if (hostHeader) return hostHeader.toLowerCase();
  try {
    return new URL(request.url).host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Defense-in-depth CSRF check for cookie-authenticated state-changing requests
 * (complements SameSite=Lax cookies).
 */
export function isSafeCookieOrigin(request: Request): boolean {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return true;

  const expectedHost = resolveExpectedHost(request);
  if (!expectedHost) return false;

  const origin = request.headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }

  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }

  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite === "cross-site") return false;

  return true;
}

export function attachSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: token,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: parseExpirySeconds(),
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}
