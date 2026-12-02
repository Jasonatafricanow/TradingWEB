// POST /api/admin/affiliates/payouts/:id/approve — 通过提现
import { NextRequest, NextResponse } from "next/server"
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { approvePayout } from "@/services/affiliate/affiliate-service"

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const { id } = await params
    const data = await approvePayout(id)
    return NextResponse.json({ data })
  } catch (err) {
    return errorResponse(err)
  }
}
