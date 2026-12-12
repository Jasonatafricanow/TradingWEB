// POST /api/admin/affiliates/payouts/:id/approve — 通过提现
import { NextRequest, NextResponse } from "next/server"
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware"
import { logActionSafely } from "@/services/admin/audit-service"
import { approvePayout } from "@/services/affiliate/affiliate-service"

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const actor = await requireUser(request);
    const { id } = await params
    const data = await approvePayout(id)
    await logActionSafely({
      userId: actor.id,
      action: "affiliate.payout_approve",
      entityType: "affiliate_payout",
      entityId: id,
    })
    return NextResponse.json({ data })
  } catch (err) {
    return errorResponse(err)
  }
}
