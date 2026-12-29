// GET /api/affiliates/dashboard — 推广者仪表盘
import { NextRequest, NextResponse } from "next/server"
import { requireUser, errorResponse } from "@/services/auth/auth-middleware"
import { getMyAffiliate, getAffiliateDashboard } from "@/services/affiliate/affiliate-service"
import { getProgramSettings } from "@/services/promotions/program-settings"

export async function GET(request: NextRequest) {
  try {
    const user = await requireUser(request)
    const { IS_DEMO_MODE } = await import("@/config/constants")
    if (IS_DEMO_MODE) {
      const { demoStore } = await import("@/lib/demo/commerce")
      const s = demoStore()
      return NextResponse.json({
        data: {
          affiliate: s.affiliate,
          referrals: s.referrals,
          program: { enabled: true, hold_days: 14 },
        },
      })
    }
    const affiliate = await getMyAffiliate(user.id)
    if (!affiliate) return NextResponse.json({ error: "Not an affiliate" }, { status: 403 })
    const [dashboard, programs] = await Promise.all([getAffiliateDashboard(affiliate.id as string), getProgramSettings()])
    return NextResponse.json({ data: { ...dashboard, program: { enabled: programs.affiliate.enabled, hold_days: programs.affiliate.holdDays } } })
  } catch (err) {
    return errorResponse(err)
  }
}
