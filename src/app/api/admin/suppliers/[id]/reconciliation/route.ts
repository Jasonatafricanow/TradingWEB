import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { getSupplierReconciliationReport } from "@/services/admin/supplier-invoice-service";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const { id } = await params;
    const report = await getSupplierReconciliationReport(id);
    return NextResponse.json({ data: report });
  } catch (error) {
    return errorResponse(error);
  }
}
