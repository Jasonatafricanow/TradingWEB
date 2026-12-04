import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { csvStream } from "@/lib/csv";
import {
  RECONCILIATION_CSV_HEADERS,
  getSupplierReconciliationCsvRows,
} from "@/services/admin/supplier-invoice-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const sp =
      "nextUrl" in request && request.nextUrl
        ? request.nextUrl.searchParams
        : new URL(request.url).searchParams;

    const rows = await getSupplierReconciliationCsvRows({
      supplierId: sp.get("supplier_id") || undefined,
      purchaseOrderId: sp.get("purchase_order_id") || undefined,
      status: sp.get("status") || undefined,
      dateFrom: sp.get("from") || undefined,
      dateTo: sp.get("to") || undefined,
      allowedStoreId,
    });

    let emitted = false;
    return new NextResponse(
      csvStream(
        RECONCILIATION_CSV_HEADERS,
        async () => {
          if (emitted) return [];
          emitted = true;
          return rows;
        },
        { bom: true },
      ),
      {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="supplier-reconciliation.csv"',
        },
      },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
