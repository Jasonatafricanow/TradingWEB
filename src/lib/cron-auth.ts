import { createHash, timingSafeEqual } from "node:crypto"

function sameSecret(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left, "utf8").digest()
  const rightDigest = createHash("sha256").update(right, "utf8").digest()
  return timingSafeEqual(leftDigest, rightDigest)
}

/**
 * Shared CRON_SECRET check (header-only).
 * Accepts `x-cron-secret` or `Authorization: Bearer <secret>`.
 * Query-string `?key=` authentication is disallowed so secrets never leak into URLs or access logs.
 */
export function isAuthorizedCronRequest(request: Request): boolean {
  const expected = process.env.CRON_SECRET
  if (!expected) return false
  const authorization = request.headers.get("authorization")
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null
  const provided = request.headers.get("x-cron-secret") || bearer
  return Boolean(provided && sameSecret(provided, expected))
}
