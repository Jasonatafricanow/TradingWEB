// src/lib/rate-limit.ts - In-memory rate limiter for Next.js API routes
import { createHash } from "node:crypto";
import { isIP } from "node:net";

type StoreEntry = { count: number; resetAt: number };
const MAX_STORE_SIZE = 10_000;
const store = new Map<string, StoreEntry>();

export const UNKNOWN_CLIENT_IP = "unknown";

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
  /**
   * Override cap applied when an identifier falls into a shared `"unknown"` IP bucket
   * (when `TRUST_PROXY_HEADERS` is not enabled). Defaults to at least `max * 5` (min 100)
   * so all users behind an unconfigured proxy are not locked out by a single low IP cap.
   */
  unknownMax?: number;
  /** Set true only when callers intentionally want the exact low `max` on an `"unknown"` key. */
  strictUnknown?: boolean;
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

function isSharedUnknownBucket(identifier: string): boolean {
  return identifier === UNKNOWN_CLIENT_IP || identifier.endsWith(`:${UNKNOWN_CLIENT_IP}`);
}

export function checkRateLimit(
  identifier: string,
  config?: Partial<RateLimitConfig>,
) {
  const cfg = { ...defaults, ...config };
  const effectiveMax =
    !cfg.strictUnknown && isSharedUnknownBucket(identifier)
      ? Math.max(cfg.max, cfg.unknownMax ?? Math.max(cfg.max * 5, 100))
      : cfg.max;
  const now = Date.now();
  const entry = store.get(identifier);

  if (!entry || entry.resetAt <= now) {
    if (!entry) pruneStoreIfNeeded(now);
    store.set(identifier, { count: 1, resetAt: now + cfg.windowMs });
    return { allowed: true, remaining: effectiveMax - 1, resetAt: now + cfg.windowMs };
  }

  entry.count++;
  if (entry.count > effectiveMax) {
    return { allowed: false, remaining: 0, resetAt: entry.resetAt };
  }
  return { allowed: true, remaining: effectiveMax - entry.count, resetAt: entry.resetAt };
}

/**
 * Proxy headers (`CF-Connecting-IP`, `X-Real-IP`, `X-Forwarded-For`) are trusted
 * ONLY when `TRUST_PROXY_HEADERS=true` is explicitly configured in the deployment
 * environment (e.g. behind Cloudflare or Nginx). When unset or false, `getClientIp`
 * ignores client-supplied forwarding headers and returns `"unknown"`.
 */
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
  const stripped = trimmed.replace(/^\[|\]$/g, "");
  if (isIP(stripped) === 0) return null;
  return stripped;
}

/**
 * Extracts the client IP from trusted proxy headers when `TRUST_PROXY_HEADERS=true`.
 * Returns `"unknown"` when proxy headers are untrusted or absent.
 */
export function getClientIp(req: Request): string {
  if (!shouldTrustProxyHeaders()) return UNKNOWN_CLIENT_IP;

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
  return UNKNOWN_CLIENT_IP;
}

function buildFallbackFingerprint(req: Request): string {
  const ua = (req.headers.get("user-agent") || "").slice(0, 200);
  const lang = (req.headers.get("accept-language") || "").slice(0, 64);
  if (!ua && !lang) return "anon";
  return createHash("sha256").update(`${ua}|${lang}`).digest("hex").slice(0, 16);
}

/**
 * Route-level rate-limit helper that respects `TRUST_PROXY_HEADERS` and avoids
 * collapsing all users onto a single low-limit `"unknown"` bucket when proxy
 * headers are unavailable, pairing with an account key or soft request fingerprint
 * alongside a high global safety ceiling.
 */
export function checkClientRateLimit(
  req: Request,
  scope: string,
  config?: Partial<RateLimitConfig> & { accountKey?: string },
) {
  const ip = getClientIp(req);
  if (ip !== UNKNOWN_CLIENT_IP) {
    return checkRateLimit(`${scope}:ip:${ip}`, config);
  }

  const cfg = { ...defaults, ...config };
  const partitionKey = config?.accountKey
    ? `${scope}:unknown:acct:${config.accountKey}`
    : `${scope}:unknown:fp:${buildFallbackFingerprint(req)}`;

  const partitionLimit = checkRateLimit(partitionKey, { ...cfg, strictUnknown: true });
  if (!partitionLimit.allowed) {
    return partitionLimit;
  }

  const globalMax = cfg.unknownMax ?? Math.max(cfg.max * 10, 200);
  return checkRateLimit(`${scope}:${UNKNOWN_CLIENT_IP}`, {
    ...cfg,
    max: globalMax,
    unknownMax: globalMax,
  });
}

export const RATE_LIMITS = {
  auth: { windowMs: 60_000, max: 10, message: "Too many auth attempts" },
  payment: { windowMs: 60_000, max: 20, message: "Too many payment requests" },
  api: { windowMs: 60_000, max: 60 },
  webhook: { windowMs: 60_000, max: 120 },
} as const;
