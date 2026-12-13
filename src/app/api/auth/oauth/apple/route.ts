import { NextRequest, NextResponse } from "next/server"
import { verifyAppleAuthorizationCode, findOrCreateUser } from "@/lib/oauth"
import { getUserFromToken, signSessionToken } from "@/services/auth/auth-service"
import { API_MESSAGES } from "@/lib/api-messages"
import { AUTH_API_MESSAGES } from "@/lib/auth-api-messages"
import { checkRateLimit, getClientIp } from "@/lib/rate-limit"
import { attachSessionCookie, extractSessionToken, isSafeCookieOrigin } from "@/lib/session-cookie"

const MAX_AUTH_CODE_LENGTH = 2048

function resolveAllowedAppleRedirectUri(requested: unknown): string | null {
  const allowed = new Set<string>()
  const primary = process.env.APPLE_REDIRECT_URI?.trim()
  if (primary) allowed.add(primary)
  const publicUri = process.env.NEXT_PUBLIC_APPLE_REDIRECT_URI?.trim()
  if (publicUri) allowed.add(publicUri)
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim()
  if (siteUrl) {
    try {
      const parsed = new URL(siteUrl)
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        allowed.add(`${parsed.origin}/auth/login`)
      }
    } catch {
      // ignore invalid site URL
    }
  }

  if (requested === undefined || requested === null || requested === "") {
    return primary || publicUri || null
  }
  if (typeof requested !== "string") return null
  const trimmed = requested.trim()
  return allowed.has(trimmed) ? trimmed : null
}

export async function POST(request: NextRequest) {
  try {
    const clientIp = getClientIp(request)
    const limit = checkRateLimit(
      `oauth:apple:${clientIp}`,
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
    const authorizationCode = body && typeof body === "object" ? (body as { authorizationCode?: unknown }).authorizationCode : undefined
    const redirectUri = body && typeof body === "object" ? (body as { redirectUri?: unknown }).redirectUri : undefined
    const userInfo = body && typeof body === "object" ? (body as { user?: { name?: unknown; email?: unknown } }).user : undefined
    const link = body && typeof body === "object" ? (body as { link?: unknown }).link : undefined

    if (typeof authorizationCode !== "string" || !authorizationCode.trim() || authorizationCode.length > MAX_AUTH_CODE_LENGTH) {
      return NextResponse.json({ error: "Missing authorization code" }, { status: 400 })
    }

    const verifiedRedirectUri = resolveAllowedAppleRedirectUri(redirectUri)
    if (!verifiedRedirectUri) {
      return NextResponse.json({ error: AUTH_API_MESSAGES.invalidRedirectUri }, { status: 400 })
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

    // Apple returns user info only on first login
    const rawName = typeof userInfo?.name === "string" ? userInfo.name.trim().slice(0, 100) : ""
    const rawEmailPrefix = typeof userInfo?.email === "string" ? userInfo.email.split("@")[0]?.trim().slice(0, 100) : ""
    const name = rawName || rawEmailPrefix || "User"

    // Verify with Apple's server using the server-validated redirect URI
    const appleUser = await verifyAppleAuthorizationCode(authorizationCode, verifiedRedirectUri)

    // Find or create user
    const result = await findOrCreateUser(
      appleUser.email,
      name,
      { provider: "apple", subject: appleUser.appleId },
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
    console.error("[oauth:apple] authentication failed", { message: rawMessage })
    const safeError =
      rawMessage === AUTH_API_MESSAGES.explicitLinkGuidance
        ? AUTH_API_MESSAGES.explicitLinkGuidance
        : AUTH_API_MESSAGES.oauthFailed
    return NextResponse.json({ error: safeError }, { status: 401 })
  }
}
