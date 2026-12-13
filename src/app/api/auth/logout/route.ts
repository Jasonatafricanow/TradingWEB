import { NextRequest, NextResponse } from "next/server";
import { revokeSession } from "@/services/auth/auth-service";
import { AuthError, errorResponse } from "@/services/auth/auth-middleware";
import { clearSessionCookie, extractSessionToken, isSafeCookieOrigin } from "@/lib/session-cookie";

export async function POST(request: NextRequest) {
  try {
    const extracted = extractSessionToken(request);
    if (extracted?.source === "cookie" && !isSafeCookieOrigin(request)) {
      throw new AuthError("Cross-site request rejected", 403);
    }
    if (extracted?.token) {
      await revokeSession(extracted.token);
    }
    const response = NextResponse.json({ data: { signedOut: true } });
    clearSessionCookie(response);
    return response;
  } catch (error) {
    return errorResponse(error);
  }
}
