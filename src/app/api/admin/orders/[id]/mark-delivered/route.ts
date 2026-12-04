import { NextRequest, NextResponse } from "next/server";
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { markDeliveredAction, OrderActionError } from "@/services/admin/order-actions-service";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    const result = await markDeliveredAction(id, { id: user.id, allowedStoreId });
    return NextResponse.json({ data: result });
  } catch (err) {
    if (err instanceof OrderActionError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err);
  }
}
