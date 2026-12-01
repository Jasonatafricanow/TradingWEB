import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { csvStream } from "@/lib/csv";
import {
  RECONCILIATION_CSV_HEADERS,
  getSupplierReconciliationCsvRows,
} from "@/services/admin/supplier-invoice-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const sp =
      "nextUrl" in request && request.nextUrl
        ? request.nextUrl.searchParams
        : new URL(request.url).searchParams;

    const rows = await getSupplierReconciliationCsvRows({
      supplierId: sp.get("supplier_id") || undefined,
      purchaseOrderId: sp.get("purchase_order_id") || undefined,
      status: sp.get("status") || undefined,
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
