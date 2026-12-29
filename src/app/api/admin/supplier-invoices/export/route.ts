import { NextRequest } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { createCsvResponse } from "@/lib/csv";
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

    const supplierId = sp.get("supplier_id") || undefined;
    const purchaseOrderId = sp.get("purchase_order_id") || undefined;
    const status = sp.get("status") || undefined;
    const dateFrom = sp.get("from") || undefined;
    const dateTo = sp.get("to") || undefined;

    const fetchPage = (offset: number, limit: number) =>
      getSupplierReconciliationCsvRows({
        supplierId,
        purchaseOrderId,
        status,
        dateFrom,
        dateTo,
        allowedStoreId,
        offset,
        limit,
      });

    return await createCsvResponse(RECONCILIATION_CSV_HEADERS, fetchPage, {
      filename: "supplier-reconciliation.csv",
      bom: true,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
