import { createHmac } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  verifyGoogleToken: vi.fn(),
  verifyAppleAuthorizationCode: vi.fn(),
  findOrCreateUser: vi.fn(),
  revokeSession: vi.fn(),
  getUserFromToken: vi.fn(),
}))

vi.mock("@/lib/db", () => ({
  db: { $client: { execute: mocks.execute } },
}))

vi.mock("@/lib/oauth", () => ({
  verifyGoogleToken: mocks.verifyGoogleToken,
  verifyAppleAuthorizationCode: mocks.verifyAppleAuthorizationCode,
  findOrCreateUser: mocks.findOrCreateUser,
}))

vi.mock("@/services/auth/auth-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/auth/auth-service")>()
  return {
    ...actual,
    revokeSession: mocks.revokeSession,
    getUserFromToken: mocks.getUserFromToken,
  }
})

import {
  DEFAULT_JWT_SECRET,
  hashPassword,
  passwordResetVersion,
  signToken,
  verifyToken,
} from "@/lib/auth-local"
import { safeRedirectPath } from "@/lib/utils"
import { resetRateLimitStore } from "@/lib/rate-limit"
import {
  SESSION_COOKIE_NAME,
  extractSessionToken,
  isSafeCookieOrigin,
} from "@/lib/session-cookie"
import { AUTH_API_MESSAGES } from "@/lib/auth-api-messages"

function b64url(input: string): string {
  return Buffer.from(input).toString("base64url")
}

function forgeTokenWithHeader(headerObj: Record<string, unknown>, payloadObj: Record<string, unknown>, secret: string): string {
  const header = b64url(JSON.stringify(headerObj))
  const body = b64url(JSON.stringify(payloadObj))
  const sig = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url")
  return `${header}.${body}.${sig}`
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  resetRateLimitStore()
  vi.stubEnv("NODE_ENV", "production")
  vi.stubEnv("DB_HOST", "127.0.0.1")
  vi.stubEnv("JWT_SECRET", "test-auth-hardening-secret-0123456789abcdef")
  vi.stubEnv("TRUST_PROXY_HEADERS", "true")
})

afterEach(() => {
  vi.unstubAllEnvs()
  resetRateLimitStore()
})

describe("JWT & redirect hardening", () => {
  it("rejects JWTs with unexpected header alg/typ or excessive size", () => {
    const secret = process.env.JWT_SECRET || DEFAULT_JWT_SECRET
    const exp = Math.floor(Date.now() / 1000) + 3600

    const valid = signToken({ sub: "u1", email: "a@example.com" })
    expect(verifyToken(valid)?.sub).toBe("u1")

    const wrongAlg = forgeTokenWithHeader({ alg: "none", typ: "JWT" }, { sub: "u1", email: "a@example.com", exp }, secret)
    expect(verifyToken(wrongAlg)).toBeNull()

    const wrongTyp = forgeTokenWithHeader({ alg: "HS256", typ: "OTHER" }, { sub: "u1", email: "a@example.com", exp }, secret)
    expect(verifyToken(wrongTyp)).toBeNull()

    const missingSub = forgeTokenWithHeader({ alg: "HS256", typ: "JWT" }, { sub: "", email: "a@example.com", exp }, secret)
    expect(verifyToken(missingSub)).toBeNull()

    expect(verifyToken("a".repeat(5000))).toBeNull()
  })

  it("blocks protocol-relative, backslash, and control-char open redirects", () => {
    expect(safeRedirectPath("/admin/orders?page=2#top")).toBe("/admin/orders?page=2#top")
    expect(safeRedirectPath("//evil.example/phish")).toBe("/products")
    expect(safeRedirectPath("/\\evil.example")).toBe("/products")
    expect(safeRedirectPath("/admin\r\nSet-Cookie: a=1")).toBe("/products")
    expect(safeRedirectPath("/\t/evil.example")).toBe("/products")
    expect(safeRedirectPath("https://evil.example")).toBe("/products")
  })
})

describe("HttpOnly cookie extraction and CSRF origin checks", () => {
  it("prefers Bearer header over cookie and extracts HttpOnly session cookie cleanly", () => {
    const cookieOnly = new Request("https://shop.example/api/auth/me", {
      headers: { cookie: `foo=bar; ${SESSION_COOKIE_NAME}=cookie-jwt-value; baz=1` },
    })
    expect(extractSessionToken(cookieOnly)).toEqual({ token: "cookie-jwt-value", source: "cookie" })

    const both = new Request("https://shop.example/api/auth/me", {
      headers: {
        authorization: "Bearer bearer-jwt-value",
        cookie: `${SESSION_COOKIE_NAME}=cookie-jwt-value`,
      },
    })
    expect(extractSessionToken(both)).toEqual({ token: "bearer-jwt-value", source: "bearer" })
  })

  it("blocks cross-site state-changing cookie requests while allowing same-origin", () => {
    const sameOrigin = new Request("https://shop.example/api/auth/logout", {
      method: "POST",
      headers: { host: "shop.example", origin: "https://shop.example" },
    })
    expect(isSafeCookieOrigin(sameOrigin)).toBe(true)

    const crossOrigin = new Request("https://shop.example/api/auth/logout", {
      method: "POST",
      headers: { host: "shop.example", origin: "https://evil.example" },
    })
    expect(isSafeCookieOrigin(crossOrigin)).toBe(false)

    const crossSiteFetch = new Request("https://shop.example/api/auth/logout", {
      method: "POST",
      headers: { host: "shop.example", "sec-fetch-site": "cross-site" },
    })
    expect(isSafeCookieOrigin(crossSiteFetch)).toBe(false)

    const crossOriginGet = new Request("https://shop.example/api/auth/me", {
      method: "GET",
      headers: { host: "shop.example", origin: "https://evil.example" },
    })
    expect(isSafeCookieOrigin(crossOriginGet)).toBe(true)
  })
})

describe("POST /api/auth/login security hardening", () => {
  it("rejects oversized passwords (>128 chars) before hitting DB or PBKDF2", async () => {
    const { POST } = await import("../login/route")
    const res = await POST(new NextRequest("https://shop.example/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "198.51.100.1" },
      body: JSON.stringify({ email: "user@example.com", password: "x".repeat(200) }),
    }))
    expect(res.status).toBe(400)
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it("rate-limits password spraying across distinct emails from one IP", async () => {
    mocks.execute.mockResolvedValue([[]])
    const { POST } = await import("../login/route")

    let lastStatus = 0
    for (let i = 0; i < 31; i++) {
      const res = await POST(new NextRequest("https://shop.example/api/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // Attacker spoofs X-Forwarded-For leftmost value on every request
          "x-forwarded-for": `203.0.113.${i + 1}, 198.51.100.99`,
        },
        body: JSON.stringify({ email: `victim${i}@example.com`, password: "WrongPassword1!" }),
      }))
      lastStatus = res.status
    }
    expect(lastStatus).toBe(429)
  })

  it("attaches HttpOnly SameSite=Lax Secure session cookie on successful login", async () => {
    const hash = hashPassword("ValidPass123!")
    mocks.execute.mockResolvedValueOnce([[{
      id: "user-1",
      email: "admin@example.com",
      name: "Admin",
      password_hash: hash,
      is_active: 1,
    }]])

    const { POST } = await import("../login/route")
    const res = await POST(new NextRequest("https://shop.example/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "198.51.100.12" },
      body: JSON.stringify({ email: "Admin@Example.com", password: "ValidPass123!" }),
    }))
    expect(res.status).toBe(200)
    const setCookie = res.headers.get("set-cookie") || ""
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`)
    expect(setCookie.toLowerCase()).toContain("httponly")
    expect(setCookie.toLowerCase()).toContain("samesite=lax")
    expect(setCookie.toLowerCase()).toContain("secure")
  })
})

describe("POST /api/auth/register security hardening", () => {
  it("fails closed in production when DB_HOST is missing", async () => {
    vi.stubEnv("DB_HOST", "")
    const { POST } = await import("../register/route")
    const res = await POST(new NextRequest("https://shop.example/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "198.51.100.20" },
      body: JSON.stringify({ email: "new@example.com", password: "StrongPassword123!" }),
    }))
    expect(res.status).toBe(503)
  })

  it("validates types, email format, and password length bounds (8..128)", async () => {
    const { POST } = await import("../register/route")

    const arrayPassword = await POST(new NextRequest("https://shop.example/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "198.51.100.21" },
      body: JSON.stringify({ email: "new@example.com", password: ["a", "b", "c", "d", "e", "f", "g", "h"] }),
    }))
    expect(arrayPassword.status).toBe(400)

    const shortPassword = await POST(new NextRequest("https://shop.example/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "198.51.100.21" },
      body: JSON.stringify({ email: "new@example.com", password: "short77" }),
    }))
    expect(shortPassword.status).toBe(400)

    const hugePassword = await POST(new NextRequest("https://shop.example/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "198.51.100.21" },
      body: JSON.stringify({ email: "new@example.com", password: "A".repeat(129) }),
    }))
    expect(hugePassword.status).toBe(400)
  })

  it("normalizes email and avoids exposing account existence on duplicate email", async () => {
    mocks.execute.mockResolvedValueOnce([[{ id: "existing-id" }]])
    const { POST } = await import("../register/route")
    const res = await POST(new NextRequest("https://shop.example/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "198.51.100.22" },
      body: JSON.stringify({ email: "  Admin@Example.com ", password: "StrongPassword123!" }),
    }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: AUTH_API_MESSAGES.registrationFailed })
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("SELECT id FROM users WHERE email = ?"),
      ["admin@example.com"],
    )
  })
})

describe("POST /api/auth/reset-password security hardening", () => {
  it("enforces is_active = 1 and revokes active POS operator sessions on password reset", async () => {
    const oldHash = hashPassword("OldPassword123!")
    const resetToken = signToken({
      sub: "staff-user-1",
      email: "staff@example.com",
      role: "password_reset",
      pwdv: passwordResetVersion(oldHash),
    }, "15m")

    mocks.execute
      .mockResolvedValueOnce([[{ id: "staff-user-1", email: "staff@example.com", password_hash: oldHash }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 2 }])

    const { POST } = await import("../reset-password/route")
    const res = await POST(new NextRequest("https://shop.example/api/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "198.51.100.30" },
      body: JSON.stringify({ token: resetToken, password: "NewStrongPassword123!" }),
    }))

    expect(res.status).toBe(200)
    expect(mocks.execute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("is_active = 1"),
      ["staff-user-1", "staff@example.com"],
    )
    expect(mocks.execute).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining("UPDATE pos_operator_sessions"),
      ["staff-user-1", "staff-user-1"],
    )
  })
})

describe("OAuth routes security hardening", () => {
  it("rejects untrusted client-supplied Apple redirectUri", async () => {
    vi.stubEnv("APPLE_REDIRECT_URI", "https://shop.example/auth/login")
    const { POST } = await import("../oauth/apple/route")
    const res = await POST(new NextRequest("https://shop.example/api/auth/oauth/apple", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "198.51.100.40" },
      body: JSON.stringify({
        authorizationCode: "code-123",
        redirectUri: "https://evil.example/steal",
      }),
    }))
    expect(res.status).toBe(400)
    expect(mocks.verifyAppleAuthorizationCode).not.toHaveBeenCalled()
  })

  it("masks internal account state errors on Google OAuth", async () => {
    mocks.verifyGoogleToken.mockResolvedValueOnce({
      email: "inactive@example.com",
      name: "Inactive",
      avatar: null,
      googleId: "g-sub-1",
    })
    mocks.findOrCreateUser.mockRejectedValueOnce(new Error("Account is inactive"))

    const { POST } = await import("../oauth/google/route")
    const res = await POST(new NextRequest("https://shop.example/api/auth/oauth/google", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "198.51.100.41" },
      body: JSON.stringify({ credential: "fake-id-token" }),
    }))
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: AUTH_API_MESSAGES.oauthFailed })
  })
})

describe("POST /api/auth/logout cookie revocation and CSRF defense", () => {
  it("rejects cross-site cookie logout and revokes + clears same-origin cookie logout", async () => {
    const { POST } = await import("../logout/route")

    const csrfRes = await POST(new NextRequest("https://shop.example/api/auth/logout", {
      method: "POST",
      headers: {
        host: "shop.example",
        origin: "https://evil.example",
        cookie: `${SESSION_COOKIE_NAME}=jwt-from-cookie`,
      },
    }))
    expect(csrfRes.status).toBe(403)
    expect(mocks.revokeSession).not.toHaveBeenCalled()

    const okRes = await POST(new NextRequest("https://shop.example/api/auth/logout", {
      method: "POST",
      headers: {
        host: "shop.example",
        origin: "https://shop.example",
        cookie: `${SESSION_COOKIE_NAME}=jwt-from-cookie`,
      },
    }))
    expect(okRes.status).toBe(200)
    expect(mocks.revokeSession).toHaveBeenCalledWith("jwt-from-cookie")
    const setCookie = okRes.headers.get("set-cookie") || ""
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=;`)
    expect(setCookie).toContain("Max-Age=0")
  })
})
