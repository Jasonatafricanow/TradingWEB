import { NextRequest, NextResponse } from "next/server"
import {
  hashPasswordAsync as hashPassword,
  verifyPasswordAsync as verifyPassword,
  signToken,
  MAX_EMAIL_LENGTH,
  MAX_PASSWORD_LENGTH,
} from "@/lib/auth-local"
import { signSessionToken } from "@/services/auth/auth-service"
import { errorResponse } from "@/services/auth/auth-middleware"
import { checkRateLimit, getClientIp, RATE_LIMITS } from "@/lib/rate-limit"
import { attachSessionCookie } from "@/lib/session-cookie"
import { IS_DEMO_MODE } from "@/config/constants"
import { AUTH_API_MESSAGES } from "@/lib/auth-api-messages"

/** Demo users for when no database is configured */
const DEMO_USERS: Record<string, { password: string; id: string; name: string }> = {
  "demo@example.com": { password: "demo123", id: "demo-user-001", name: "Demo User" },
  "admin@globaltrade.enterprise": { password: "admin123", id: "demo-admin-001", name: "Admin" },
}

const DUMMY_PASSWORD_HASH = hashPassword("invalid-login-dummy-password")

function tooManyAttemptsResponse(resetAt: number) {
  const retryAfter = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))
  return NextResponse.json(
    { error: AUTH_API_MESSAGES.tooManyLoginAttempts },
    { status: 429, headers: { "Retry-After": String(retryAfter) } },
  )
}

export async function POST(request: NextRequest) {
  try {
    // production 缺 DB_HOST → fail-closed，拒绝签发 demo token（明确配置错误；显式 TRADINGWEB_DEMO_MODE 除外）
    if (!IS_DEMO_MODE && process.env.NODE_ENV === "production" && (!process.env.DB_HOST || process.env.DB_HOST.trim() === "")) {
      return NextResponse.json(
        { error: "Server is not configured (missing DB_HOST in production)" },
        { status: 503 },
      )
    }

    const body = await request.json().catch(() => null)
    const email = body && typeof body === "object" ? (body as { email?: unknown }).email : undefined
    const password = body && typeof body === "object" ? (body as { password?: unknown }).password : undefined

    const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : ""
    if (!normalizedEmail || normalizedEmail.length > MAX_EMAIL_LENGTH || typeof password !== "string" || !password) {
      return NextResponse.json({ error: "Email and password are required" }, { status: 400 })
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      return NextResponse.json({ error: AUTH_API_MESSAGES.passwordTooLong }, { status: 400 })
    }

    const clientIp = getClientIp(request)
    // Per-IP limit mitigates password spraying across many accounts from one IP.
    const ipLimit = checkRateLimit(
      `login:ip:${clientIp}`,
      { ...RATE_LIMITS.auth, windowMs: 5 * 60_000, max: clientIp === "unknown" ? 100 : 30 },
    )
    if (!ipLimit.allowed) {
      return tooManyAttemptsResponse(ipLimit.resetAt)
    }

    // Per-(IP, account) limit mitigates targeted brute-force against one account.
    const pairLimit = checkRateLimit(
      `login:${clientIp}:${normalizedEmail}`,
      { ...RATE_LIMITS.auth, windowMs: 5 * 60_000, max: 10 },
    )
    if (!pairLimit.allowed) {
      return tooManyAttemptsResponse(pairLimit.resetAt)
    }

    // Per-account limit mitigates distributed brute-force across many IPs.
    if (clientIp !== "unknown") {
      const accountLimit = checkRateLimit(
        `login:acct:${normalizedEmail}`,
        { windowMs: 15 * 60_000, max: 25 },
      )
      if (!accountLimit.allowed) {
        return tooManyAttemptsResponse(accountLimit.resetAt)
      }
    }

    // ═══════ DEMO MODE (no DB required) ═══════
    if (IS_DEMO_MODE) {
      const demoUser = DEMO_USERS[normalizedEmail]
      if (!demoUser || demoUser.password !== password.trim()) {
        return NextResponse.json({
          error: "Demo mode — use demo@example.com / demo123"
        }, { status: 401 })
      }
      const token = signToken({ sub: demoUser.id, email: normalizedEmail })
      const response = NextResponse.json({
        data: {
          token,
          user: { id: demoUser.id, email: normalizedEmail, name: demoUser.name },
        }
      })
      attachSessionCookie(response, token)
      return response
    }

    // ═══════ PRODUCTION MODE (DB required) ═══════
    const { db } = await import("@/lib/db")

    let users: { id: string; email: string; name: string | null; password_hash: string | null; is_active: number }[] = []
    try {
      const [rows] = await db.$client.execute(
        "SELECT id, email, name, password_hash, is_active FROM users WHERE email = ? LIMIT 1",
        [normalizedEmail],
      )
      users = rows as typeof users
    } catch {
      return NextResponse.json({ error: "System error, please try again later" }, { status: 500 })
    }

    const user = users[0]
    if (!user) {
      // Keep the missing-user path computationally close to a bad-password path.
      await verifyPassword(password, await DUMMY_PASSWORD_HASH)
      return NextResponse.json({ error: AUTH_API_MESSAGES.invalidCredentials }, { status: 401 })
    }

    const passwordHash = user.password_hash || await DUMMY_PASSWORD_HASH
    const passwordOk = await verifyPassword(password, passwordHash)
    if (!user.is_active || !user.password_hash || !passwordOk) {
      return NextResponse.json({ error: AUTH_API_MESSAGES.invalidCredentials }, { status: 401 })
    }

    const token = signSessionToken(user, user.password_hash)
    const response = NextResponse.json({
      data: {
        token,
        user: { id: user.id, email: user.email, name: user.name },
      }
    })
    attachSessionCookie(response, token)
    return response
  } catch (err) {
    return errorResponse(err)
  }
}
