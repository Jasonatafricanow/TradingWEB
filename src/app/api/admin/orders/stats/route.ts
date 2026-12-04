import { NextRequest, NextResponse } from "next/server";
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { getOrderStats } from "@/services/admin/orders-service";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const stats = await getOrderStats(allowedStoreId);
    return NextResponse.json({ data: stats });
  } catch (err) {
    return errorResponse(err);
  }
}
