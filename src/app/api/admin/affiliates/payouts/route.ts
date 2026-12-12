// GET /api/admin/affiliates/payouts — 提现列表
import { NextRequest, NextResponse } from "next/server"
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { listPayouts } from "@/services/affiliate/affiliate-service"

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const status = request.nextUrl.searchParams.get("status") || "pending";
    const result = await listPayouts(status);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
