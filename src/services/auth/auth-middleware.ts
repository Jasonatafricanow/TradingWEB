import { NextResponse } from "next/server"
import { IS_DEMO_MODE } from "@/config/constants"
import { AppError } from "@/lib/errors"
import { extractSessionToken, isSafeCookieOrigin } from "@/lib/session-cookie"
import { getUserFromToken } from "./auth-service"

export class AuthError extends Error {
  constructor(message: string, public status: number = 401) {
    super(message)
    this.name = "AuthError"
  }
}

export interface AuthenticatedUser {
  id: string
  email: string
  name?: string | null
  role?: string
  staffId?: string
}

export async function requireUser(request: Request): Promise<AuthenticatedUser> {
  if (!process.env.JWT_SECRET && (!IS_DEMO_MODE || process.env.NODE_ENV === "production")) {
    throw new AuthError("Authentication is not configured", 500)
  }

  const extracted = extractSessionToken(request)
  if (!extracted) {
    throw new AuthError("Not authenticated")
  }

  if (extracted.source === "cookie" && !isSafeCookieOrigin(request)) {
    throw new AuthError("Cross-site request rejected", 403)
  }

  const user = await getUserFromToken(extracted.token)

  if (!user) {
    throw new AuthError("Session expired, please sign in again")
  }

  return user
}

export async function requireStaffRole(request: Request, allowedRoles: string[]): Promise<void> {
  try {
    const user = await requireUser(request)
    const hasStaffIdentity = Boolean(user.staffId) || (IS_DEMO_MODE && process.env.NODE_ENV !== "production")
    if (user.role === "manager") {
      // For section-governed admin API routes, manager access is strictly controlled
      // by role-permissions grants, never bypassed by hardcoded "manager" in allowedRoles.
      const { sectionForApiPath } = await import("@/lib/admin-sections")
      const pathname = new URL(request.url).pathname
      const section = sectionForApiPath(pathname)
      if (section !== null) {
        if (hasStaffIdentity && await managerGrantCovers(request)) {
          return
        }
        throw new AuthError("Insufficient permissions", 403)
      }
      if (hasStaffIdentity && allowedRoles.includes("manager")) {
        return
      }
      throw new AuthError("Insufficient permissions", 403)
    }
    if (IS_DEMO_MODE && process.env.NODE_ENV !== "production" && user.role && allowedRoles.includes(user.role)) {
      return
    }
    if (user.staffId && user.role && allowedRoles.includes(user.role)) {
      return
    }
    throw new AuthError("Insufficient permissions", 403)
  } catch (err) {
    if (err instanceof AuthError) throw err
    throw new AuthError("Permission check failed", 403)
  }
}

export async function managerGrantCovers(request: Request): Promise<boolean> {
  const { managerMayUse } = await import("@/lib/admin-sections")
  const { loadManagerGrant } = await import("@/services/admin/role-permissions-service")
  const pathname = new URL(request.url).pathname
  return managerMayUse(await loadManagerGrant(), pathname)
}

export function withAuth<T extends (...args: unknown[]) => Promise<Response>>(
  handler: (user: AuthenticatedUser, ...args: Parameters<T>) => Promise<Response>
): T {
  return (async (...args: unknown[]) => {
    const request = args[0] as Request
    try {
      const user = await requireUser(request)
      return handler(user, ...(args as Parameters<T>))
    } catch (err) {
      if (err instanceof AuthError) {
        return NextResponse.json({ error: err.message }, { status: err.status })
      }
      return NextResponse.json({ error: "Authentication failed" }, { status: 500 })
    }
  }) as T
}

export function errorResponse(err: unknown): NextResponse {
  const message = err instanceof Error ? err.message : "Internal server error";
  // AuthError/AppError 取各自 status；其他错误统一 500。
  // 兼容旧 `(err as { status?: number }).status === 400` 的写法。
  const fallbackStatus =
    typeof (err as { status?: number } | null)?.status === "number"
      ? (err as { status: number }).status
      : 500;
  const status =
    err instanceof AuthError ? err.status :
    err instanceof AppError ? err.status :
    err instanceof Error && err.name === "ValidationError" ? 400 :
    fallbackStatus;
  // 统一错误体：与 TradingWEB POS PosApiError 形态一致。
  const body: Record<string, unknown> = { error: message };
  if (err instanceof AppError) {
    body.error = {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
      details: err.details,
    };
  }
  // 错误日志：5xx 写到 stderr，4xx 仅在开发环境输出。
  if (status >= 500) {
    // Hide internal messages, but keep the stable code/retryable contract for clients.
    body.error = err instanceof AppError
      ? { code: err.code, message: "Internal server error", retryable: err.retryable }
      : "Internal server error";
    console.error("[api-error]", { status, message, err });
  } else if (process.env.NODE_ENV !== "production") {
    console.warn("[api-warn]", { status, message });
  }
  return NextResponse.json(body, { status });
}
