import { NextRequest, NextResponse } from "next/server"
import {
  verifyToken,
  hashPasswordAsync as hashPassword,
  passwordResetVersion,
  safeTimingEqualString,
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
} from "@/lib/auth-local"
import { errorResponse } from "@/services/auth/auth-middleware"
import { checkRateLimit, getClientIp } from "@/lib/rate-limit"
import { db } from "@/lib/db"
import { IS_DEMO_MODE } from "@/config/constants"
import { AUTH_API_MESSAGES } from "@/lib/auth-api-messages"

export async function POST(request: NextRequest) {
  try {
    const clientIp = getClientIp(request)
    const limit = checkRateLimit(
      `reset-password:ip:${clientIp}`,
      { windowMs: 15 * 60_000, max: clientIp === "unknown" ? 30 : 10 },
    )
    if (!limit.allowed) {
      const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))
      return NextResponse.json(
        { error: AUTH_API_MESSAGES.tooManyResetRequests },
        { status: 429, headers: { "Retry-After": String(retryAfter) } },
      )
    }

    const body = await request.json().catch(() => null)
    const token = body && typeof body === "object" ? (body as { token?: unknown }).token : undefined
    const password = body && typeof body === "object" ? (body as { password?: unknown }).password : undefined

    if (typeof token !== "string" || !token.trim()) {
      return NextResponse.json({ error: "Reset token is required" }, { status: 400 })
    }
    if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
      return NextResponse.json({ error: AUTH_API_MESSAGES.passwordLengthRange }, { status: 400 })
    }

    const payload = verifyToken(token)
    if (!payload || payload.role !== "password_reset" || !payload.pwdv) {
      return NextResponse.json({ error: AUTH_API_MESSAGES.invalidResetLink }, { status: 400 })
    }

    if (IS_DEMO_MODE) {
      return NextResponse.json({
        data: { message: "Password reset successful in demo mode." },
      })
    }

    const [rows] = await db.$client.execute(
      "SELECT id, email, password_hash FROM users WHERE id = ? AND email = ? AND is_active = 1 LIMIT 1",
      [payload.sub, payload.email],
    )
    const users = rows as { id: string; email: string; password_hash: string | null }[]
    const user = users[0]

    if (!user) {
      return NextResponse.json({ error: AUTH_API_MESSAGES.invalidResetLink }, { status: 400 })
    }

    const currentVersion = passwordResetVersion(user.password_hash)
    if (!safeTimingEqualString(currentVersion, payload.pwdv)) {
      return NextResponse.json({ error: AUTH_API_MESSAGES.invalidResetLink }, { status: 400 })
    }

    const passwordHash = await hashPassword(password)
    const [result] = await db.$client.execute(
      "UPDATE users SET password_hash = ?, updated_at = NOW() WHERE id = ? AND email = ? AND is_active = 1 AND password_hash <=> ?",
      [passwordHash, user.id, user.email, user.password_hash],
    )
    const affectedRows = Number((result as { affectedRows?: number }).affectedRows ?? 0)
    if (affectedRows !== 1) {
      return NextResponse.json({ error: AUTH_API_MESSAGES.invalidResetLink }, { status: 400 })
    }

    // Revoke any active POS operator sessions tied to this user or their staff identity.
    try {
      await db.$client.execute(
        `UPDATE pos_operator_sessions
         SET revoked_at = NOW()
         WHERE revoked_at IS NULL
           AND (account_user_id = ? OR staff_id IN (SELECT id FROM staff WHERE user_id = ?))`,
        [user.id, user.id],
      )
    } catch (err) {
      console.warn("[auth/reset-password] pos_operator_sessions revoke skipped:", err)
    }

    return NextResponse.json({
      data: { message: "Password reset successful. Please sign in with the new password." },
    })
  } catch (err) {
    return errorResponse(err)
  }
}
