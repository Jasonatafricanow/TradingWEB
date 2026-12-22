import { NextRequest, NextResponse } from "next/server"
import { API_MESSAGES } from "@/lib/api-messages"
import { DEFAULT_CURRENCY } from "@/config/currency"
import { checkClientRateLimit } from "@/lib/rate-limit"
import { detectCurrencyFromHeaders } from "@/services/geo-currency-service"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  try {
    const limit = checkClientRateLimit(request, "currency-detect", {
      windowMs: 60_000,
      max: 30,
    })
    if (!limit.allowed) {
      const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))
      return NextResponse.json(
        { error: API_MESSAGES.tooManyCurrencyRequests },
        { status: 429, headers: { "Retry-After": String(retryAfter) } },
      )
    }

    const detected = await detectCurrencyFromHeaders(request.headers)
    return NextResponse.json({ data: detected })
  } catch {
    return NextResponse.json({
      data: { currency: DEFAULT_CURRENCY, countryCode: null, source: "fallback" },
    })
  }
}
