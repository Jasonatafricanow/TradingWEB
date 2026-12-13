import { NextRequest, NextResponse } from "next/server"
import {
  hashPasswordAsync as hashPassword,
  signToken,
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
  MAX_EMAIL_LENGTH,
} from "@/lib/auth-local"
import { signSessionToken } from "@/services/auth/auth-service"
import { errorResponse } from "@/services/auth/auth-middleware"
import { checkRateLimit, getClientIp } from "@/lib/rate-limit"
import { attachSessionCookie } from "@/lib/session-cookie"
import { AUTH_API_MESSAGES } from "@/lib/auth-api-messages"
import { randomUUID } from "node:crypto"
import { IS_DEMO_MODE } from "@/config/constants"

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_NAME_LENGTH = 100

export async function POST(request: NextRequest) {
  try {
    if (process.env.NODE_ENV === "production" && (!process.env.DB_HOST || process.env.DB_HOST.trim() === "")) {
      return NextResponse.json(
        { error: AUTH_API_MESSAGES.missingDbHostInProduction },
        { status: 503 },
      )
    }

    const clientIp = getClientIp(request)
    const limit = checkRateLimit(
      `register:ip:${clientIp}`,
      { windowMs: 15 * 60_000, max: clientIp === "unknown" ? 30 : 10 },
    )
    if (!limit.allowed) {
      const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))
      return NextResponse.json(
        { error: AUTH_API_MESSAGES.tooManyRegistrationAttempts },
        { status: 429, headers: { "Retry-After": String(retryAfter) } },
      )
    }

    const body = await request.json().catch(() => null)
    const rawEmail = body && typeof body === "object" ? (body as { email?: unknown }).email : undefined
    const rawPassword = body && typeof body === "object" ? (body as { password?: unknown }).password : undefined
    const rawName = body && typeof body === "object" ? (body as { name?: unknown }).name : undefined

    const normalizedEmail = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : ""
    if (!normalizedEmail || typeof rawPassword !== "string" || !rawPassword) {
      return NextResponse.json({ error: "Email and password are required" }, { status: 400 })
    }
    if (normalizedEmail.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(normalizedEmail)) {
      return NextResponse.json({ error: AUTH_API_MESSAGES.invalidEmail }, { status: 400 })
    }
    if (rawPassword.length < MIN_PASSWORD_LENGTH || rawPassword.length > MAX_PASSWORD_LENGTH) {
      return NextResponse.json({ error: AUTH_API_MESSAGES.passwordLengthRange }, { status: 400 })
    }
    const normalizedName =
      typeof rawName === "string" ? rawName.trim().slice(0, MAX_NAME_LENGTH) || null : null

    // ═══════ DEMO MODE ═══════
    if (IS_DEMO_MODE) {
      const id = randomUUID()
      const token = signToken({ sub: id, email: normalizedEmail })
      const response = NextResponse.json({
        data: { token, user: { id, email: normalizedEmail, name: normalizedName } }
      })
      attachSessionCookie(response, token)
      return response
    }

    // ═══════ PRODUCTION MODE ═══════
    const { db } = await import('@/lib/db')

    const [existing] = await db.$client.execute(
      'SELECT id FROM users WHERE email = ? LIMIT 1',
      [normalizedEmail]
    )
    const existingRows = existing as { id: string }[]
    // Compute the hash on both paths to equalize timing and avoid leaking account existence.
    const passwordHash = await hashPassword(rawPassword)
    if (existingRows.length > 0) {
      return NextResponse.json({ error: AUTH_API_MESSAGES.registrationFailed }, { status: 400 })
    }

    const id = randomUUID()
    await db.$client.execute(
      'INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)',
      [id, normalizedEmail, normalizedName, passwordHash]
    )

    const token = signSessionToken({ id, email: normalizedEmail }, passwordHash)
    const response = NextResponse.json({
      data: { token, user: { id, email: normalizedEmail, name: normalizedName } }
    })
    attachSessionCookie(response, token)
    return response
  } catch (err) {
    return errorResponse(err)
  }
}
