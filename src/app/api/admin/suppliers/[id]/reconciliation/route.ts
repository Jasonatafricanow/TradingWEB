import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { getSupplierReconciliationReport } from "@/services/admin/supplier-invoice-service";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    const sp =
      "nextUrl" in request && request.nextUrl
        ? request.nextUrl.searchParams
        : new URL(request.url).searchParams;
    const report = await getSupplierReconciliationReport(id, {
      status: sp.get("status") || undefined,
      dateFrom: sp.get("from") || undefined,
      dateTo: sp.get("to") || undefined,
      allowedStoreId,
    });
    return NextResponse.json({ data: report });
  } catch (error) {
    return errorResponse(error);
  }
}
