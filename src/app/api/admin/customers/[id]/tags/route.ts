import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { getCustomerDetail, updateCustomerTags } from "@/services/admin/customer-service";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { logActionSafely } from "@/services/admin/audit-service";

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const operator = await requireUser(request);
    const storeId = await resolveStaffStoreScope(operator);
    const { id } = await params;
    if (storeId !== null) {
      const scoped = await getCustomerDetail(id, { storeId });
      if (!scoped) {
        throw new AuthError("Customer is outside your assigned store scope", 403);
      }
    }
    const body = await request.json();
    const result = await updateCustomerTags(id, body.tags || "");
    await logActionSafely({
      userId: operator.id,
      action: "customer.update_tags",
      entityType: "customer",
      entityId: id,
      details: { tags: body.tags || "" },
    });
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
