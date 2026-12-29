// GET /api/affiliates/eligibility — 提现资格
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
      const aff = demoStore().affiliate
      const eligible = aff.status === "active" && Number(aff.balance) >= Number(aff.min_payout)
      return NextResponse.json({
        data: {
          eligible,
          balance: Number(aff.balance),
          min_payout: Number(aff.min_payout),
          status: aff.status,
        },
      })
    }
    const affiliate = await getMyAffiliate(user.id)
    if (!affiliate) return NextResponse.json({ error: "Not an affiliate" }, { status: 403 })
    const eligibility = await commissionService.checkEligibility(affiliate.id)
    return NextResponse.json({ data: eligibility })
  } catch (err) {
    return errorResponse(err)
  }
}
