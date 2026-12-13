// src/lib/rate-limit.ts - In-memory rate limiter for Next.js API routes

type StoreEntry = { count: number; resetAt: number };
const MAX_STORE_SIZE = 10_000;
const store = new Map<string, StoreEntry>();

// Clean expired entries every 5 min
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [k, v] of store)
    if (v.resetAt < now) store.delete(k);
}, 300_000);
cleanupTimer.unref?.();

export interface RateLimitConfig {
  windowMs: number;
  max: number;
  message?: string;
}

const defaults: RateLimitConfig = { windowMs: 60_000, max: 60 };

function pruneStoreIfNeeded(now: number): void {
  if (store.size < MAX_STORE_SIZE) return;
  for (const [k, v] of store) {
    if (v.resetAt <= now) store.delete(k);
  }
  while (store.size >= MAX_STORE_SIZE) {
    const oldestKey = store.keys().next().value;
    if (oldestKey === undefined) break;
    store.delete(oldestKey);
  }
}

export function resetRateLimitStore(): void {
  store.clear();
}

export function checkRateLimit(
  identifier: string,
  config?: Partial<RateLimitConfig>,
) {
  const cfg = { ...defaults, ...config };
  const now = Date.now();
  const entry = store.get(identifier);

  if (!entry || entry.resetAt <= now) {
    if (!entry) pruneStoreIfNeeded(now);
    store.set(identifier, { count: 1, resetAt: now + cfg.windowMs });
    return { allowed: true, remaining: cfg.max - 1, resetAt: now + cfg.windowMs };
  }

  entry.count++;
  if (entry.count > cfg.max) {
    return { allowed: false, remaining: 0, resetAt: entry.resetAt };
  }
  return { allowed: true, remaining: cfg.max - entry.count, resetAt: entry.resetAt };
}

export function shouldTrustProxyHeaders(): boolean {
  return process.env.TRUST_PROXY_HEADERS === "true";
}

function getTrustedProxyHops(): number {
  const raw = Number.parseInt(process.env.TRUST_PROXY_HOPS || "1", 10);
  return Number.isFinite(raw) && raw >= 1 ? Math.min(raw, 10) : 1;
}

function sanitizeIp(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.length > 64) return null;
  if (/[\r\n\s,]/.test(trimmed)) return null;
  return trimmed;
}

export function getClientIp(req: Request): string {
  if (!shouldTrustProxyHeaders()) return "unknown";

  // Prefer single-value proxy-overwritten headers (Cloudflare / Nginx) which
  // cannot be trivially prefixed by client-spoofed X-Forwarded-For values.
  const cfIp = sanitizeIp(req.headers.get("cf-connecting-ip"));
  if (cfIp) return cfIp;

  const realIp = sanitizeIp(req.headers.get("x-real-ip"));
  if (realIp) return realIp;

  // For X-Forwarded-For, take the rightmost entry added by the trusted proxy
  // chain (controlled by TRUST_PROXY_HOPS, default 1) rather than the leftmost
  // client-controlled value.
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    const parts = fwd
      .split(",")
      .map((part) => sanitizeIp(part))
      .filter((part): part is string => Boolean(part));
    if (parts.length > 0) {
      const hops = getTrustedProxyHops();
      return parts[Math.max(0, parts.length - hops)];
    }
  }
  return "unknown";
}

export const RATE_LIMITS = {
  auth: { windowMs: 60_000, max: 10, message: "Too many auth attempts" },
  payment: { windowMs: 60_000, max: 20, message: "Too many payment requests" },
  api: { windowMs: 60_000, max: 60 },
  webhook: { windowMs: 60_000, max: 120 },
} as const;
