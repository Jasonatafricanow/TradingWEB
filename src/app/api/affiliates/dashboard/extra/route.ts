// GET /api/affiliates/dashboard-extra — 仪表盘额外数据
import { NextRequest, NextResponse } from "next/server"
import { requireUser, errorResponse } from "@/services/auth/auth-middleware"
import { getMyAffiliate } from "@/services/affiliate/affiliate-service"
import { commissionService } from "@/services/affiliate/commission-service"

export async function GET(request: NextRequest) {
  try {
    const user = await requireUser(request)
    const { IS_DEMO_MODE } = await import("@/config/constants")
    if (IS_DEMO_MODE) {
      const { demoStore } = await import("@/lib/demo/commerce")
      const s = demoStore()
      return NextResponse.json({
        data: {
          pendingCommission: s.referrals
            .filter((r) => r.status === "pending")
            .reduce((sum, r) => sum + Number(r.commission), 0)
            .toFixed(2),
          settledCommission: s.referrals
            .filter((r) => r.status === "settled")
            .reduce((sum, r) => sum + Number(r.commission), 0)
            .toFixed(2),
          referralCount: s.referrals.length,
        },
      })
    }
    const affiliate = await getMyAffiliate(user.id)
    if (!affiliate) return NextResponse.json({ error: "Not an affiliate" }, { status: 403 })
    const extra = await commissionService.getExtra(affiliate.id as string)
    return NextResponse.json({ data: extra })
  } catch (err) {
    return errorResponse(err)
  }
}
