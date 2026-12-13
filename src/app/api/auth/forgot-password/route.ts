import { NextRequest, NextResponse } from "next/server"
import { passwordResetVersion, signToken, MAX_EMAIL_LENGTH } from "@/lib/auth-local"
import { errorResponse } from "@/services/auth/auth-middleware"
import { checkRateLimit, getClientIp } from "@/lib/rate-limit"
import { IS_DEMO_MODE } from "@/config/constants"
import { AUTH_API_MESSAGES } from "@/lib/auth-api-messages"

const GENERIC_RESET_MESSAGE = "If the email is registered, a reset link will be sent."
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function tooManyResetResponse(resetAt: number) {
  const retryAfter = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))
  return NextResponse.json(
    { error: AUTH_API_MESSAGES.tooManyResetRequests },
    { status: 429, headers: { "Retry-After": String(retryAfter) } },
  )
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null)
    const email = body && typeof body === "object" ? (body as { email?: unknown }).email : undefined
    const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : ""

    if (!normalizedEmail || normalizedEmail.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(normalizedEmail)) {
      return NextResponse.json({ error: "Email is required" }, { status: 400 })
    }

    const clientIp = getClientIp(request)
    const ipLimit = checkRateLimit(
      `forgot-password:ip:${clientIp}`,
      { windowMs: 15 * 60_000, max: clientIp === "unknown" ? 50 : 15 },
    )
    if (!ipLimit.allowed) {
      return tooManyResetResponse(ipLimit.resetAt)
    }

    const limit = checkRateLimit(
      `forgot-password:${clientIp}:${normalizedEmail}`,
      { windowMs: 15 * 60_000, max: 5 },
    )
    if (!limit.allowed) {
      return tooManyResetResponse(limit.resetAt)
    }

    if (IS_DEMO_MODE) {
      const resetToken = signToken({
        sub: normalizedEmail,
        email: normalizedEmail,
        role: "password_reset",
        pwdv: passwordResetVersion(null),
      }, "15m")
      return NextResponse.json({
        data: {
          message: "Demo reset link generated.",
          reset_url: `/auth/reset-password?token=${resetToken}`,
          token: resetToken,
        },
      })
    }

    // Validate deployment configuration before looking up the account so a
    // configuration error cannot reveal whether the email is registered.
    let siteUrl: URL
    try {
      siteUrl = new URL(process.env.NEXT_PUBLIC_SITE_URL?.trim() || "")
      if (!['http:', 'https:'].includes(siteUrl.protocol)
        || siteUrl.username || siteUrl.password || siteUrl.search || siteUrl.hash) {
        throw new Error("Invalid reset destination")
      }
    } catch {
      return NextResponse.json(
        { error: AUTH_API_MESSAGES.resetUnavailable },
        { status: 503 },
      )
    }

    const { db } = await import("@/lib/db")
    const [rows] = await db.$client.execute(
      "SELECT id, email, password_hash FROM users WHERE email = ? AND is_active = 1 LIMIT 1",
      [normalizedEmail],
    )
    const users = rows as { id: string; email: string; password_hash: string | null }[]

    if (users.length > 0) {
      const user = users[0]
      const resetToken = signToken({
        sub: user.id,
        email: user.email,
        role: "password_reset",
        pwdv: passwordResetVersion(user.password_hash),
      }, "15m")
      const resetUrl = `${siteUrl.href.replace(/\/+$/, "")}/auth/reset-password?token=${resetToken}`

      try {
        const { sendPasswordResetEmail } = await import("@/services/notifications/email-service")
        await sendPasswordResetEmail(user.email, resetUrl)
      } catch (error) {
        // Keep the public response enumeration-safe while preserving a server-side signal.
        console.error("[forgot-password] reset email delivery failed", error)
      }
    }

    return NextResponse.json({
      data: {
        message: GENERIC_RESET_MESSAGE,
      },
    })
  } catch (err) {
    return errorResponse(err)
  }
}
