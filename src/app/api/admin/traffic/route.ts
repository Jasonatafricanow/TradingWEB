import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { getTrafficSummary } from "@/services/admin/traffic-service"
import { ValidationError } from "@/lib/errors"

// GET /api/admin/traffic
export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    await requireUser(request)
    const rawDays = request.nextUrl.searchParams.get("days")
    let days = 30
    if (rawDays !== null && rawDays.trim() !== "") {
      const parsed = Number(rawDays)
      if (!Number.isFinite(parsed)) {
        throw new ValidationError("Invalid days parameter")
      }
      days = Math.min(365, Math.max(1, Math.trunc(parsed)))
    }
    const result = await getTrafficSummary(days)
    return NextResponse.json({ data: result })
  } catch (err) {
    return errorResponse(err)
  }
}
