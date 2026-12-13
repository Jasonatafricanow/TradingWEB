import { NextRequest, NextResponse } from "next/server"
import { verifyGoogleToken, findOrCreateUser } from "@/lib/oauth"
import { getUserFromToken, signSessionToken } from "@/services/auth/auth-service"
import { API_MESSAGES } from "@/lib/api-messages"
import { AUTH_API_MESSAGES } from "@/lib/auth-api-messages"
import { checkRateLimit, getClientIp } from "@/lib/rate-limit"
import { attachSessionCookie, extractSessionToken, isSafeCookieOrigin } from "@/lib/session-cookie"

const MAX_CREDENTIAL_LENGTH = 8192

export async function POST(request: NextRequest) {
  try {
    const clientIp = getClientIp(request)
    const limit = checkRateLimit(
      `oauth:google:${clientIp}`,
      { windowMs: 5 * 60_000, max: clientIp === "unknown" ? 60 : 20 },
    )
    if (!limit.allowed) {
      const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))
      return NextResponse.json(
        { error: AUTH_API_MESSAGES.tooManyOAuthAttempts },
        { status: 429, headers: { "Retry-After": String(retryAfter) } },
      )
    }

    const body = await request.json().catch(() => null)
    const credential = body && typeof body === "object" ? (body as { credential?: unknown }).credential : undefined
    const link = body && typeof body === "object" ? (body as { link?: unknown }).link : undefined

    if (typeof credential !== "string" || !credential.trim() || credential.length > MAX_CREDENTIAL_LENGTH) {
      return NextResponse.json({ error: "Missing credential" }, { status: 400 })
    }

    let linkUserId: string | undefined
    if (link === true) {
      const extracted = extractSessionToken(request)
      if (extracted?.source === "cookie" && !isSafeCookieOrigin(request)) {
        return NextResponse.json({ error: AUTH_API_MESSAGES.crossSiteRejected }, { status: 403 })
      }
      const user = extracted ? await getUserFromToken(extracted.token) : null
      if (!user) return NextResponse.json({ error: API_MESSAGES.signInBeforeLinking }, { status: 401 })
      linkUserId = user.id
    }

    // Verify Google ID token
    const googleUser = await verifyGoogleToken(credential)

    // Find or create user in our database
    const result = await findOrCreateUser(
      googleUser.email,
      googleUser.name,
      { provider: "google", subject: googleUser.googleId },
      linkUserId,
    )

    // Issue our JWT
    const token = signSessionToken(result, result.passwordHash)

    const response = NextResponse.json({
      data: {
        token,
        user: { id: result.id, email: result.email, name: result.name },
        isNew: result.isNew,
      },
    })
    attachSessionCookie(response, token)
    return response
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : ""
    console.error("[oauth:google] authentication failed", { message: rawMessage })
    const safeError =
      rawMessage === AUTH_API_MESSAGES.explicitLinkGuidance
        ? AUTH_API_MESSAGES.explicitLinkGuidance
        : AUTH_API_MESSAGES.oauthFailed
    return NextResponse.json({ error: safeError }, { status: 401 })
  }
}
