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
    const body = (await request.json().catch(() => ({}))) as { reference?: unknown; note?: unknown } | null
    const reference = typeof body?.reference === "string" ? body.reference.trim().slice(0, 120) : null
    const data = await approvePayout(id)
    await logActionSafely({
      userId: actor.id,
      action: "affiliate.payout_approve",
      entityType: "affiliate_payout",
      entityId: id,
      details: { reference },
    })
    return NextResponse.json({ data })
  } catch (err) {
    return errorResponse(err)
  }
}
