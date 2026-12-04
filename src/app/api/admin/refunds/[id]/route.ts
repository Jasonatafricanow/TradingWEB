import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import { getRefund } from "@/services/admin/refund-service"
import { NotFoundError } from "@/lib/errors"

// GET /api/admin/refunds/[id] — 获取退款详情
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params
    const data = await getRefund(id, allowedStoreId)
    if (!data) {
      throw new NotFoundError("Refund not found");
    }
    return NextResponse.json({ data })
  } catch (err) {
    return errorResponse(err)
  }
}
