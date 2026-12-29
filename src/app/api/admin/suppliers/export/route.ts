import { NextRequest } from "next/server";
import { createCsvResponse } from "@/lib/csv";
import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { listSuppliers } from "@/services/admin/supplier-service";
import { logActionSafely } from "@/services/admin/audit-service";

const HEADERS = [
  "Code",
  "Name",
  "Status",
  "Contact Name",
  "Phone",
  "Email",
  "Address",
  "Purchase Orders",
  "Active SKU Quotes",
  "Pending Variance Invoices",
  "Notes",
];

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const params = request.nextUrl.searchParams;
    const search = params.get("search") || undefined;
    const activeParam = params.get("active");
    const active = activeParam === "true" ? true : activeParam === "false" ? false : undefined;

    const fetchPage = async (offset: number, limit: number) => {
      const rows = await listSuppliers({ search, active, allowedStoreId, offset, limit });
      return rows.map((s) => [
        s.code,
        s.name,
        s.is_active ? "active" : "inactive",
        s.contact_name || "",
        s.contact_phone || "",
        s.contact_email || "",
        s.address || "",
        s.purchase_order_count ?? 0,
        s.active_sku_count ?? 0,
        s.pending_variance_count ?? 0,
        s.notes || "",
      ]);
    };

    return await createCsvResponse(HEADERS, fetchPage, {
      filename: "suppliers-directory.csv",
      bom: true,
      onFirstPageReady: (firstPageCount) =>
        logActionSafely({
          userId: user.id,
          action: "supplier.export",
          entityType: "supplier",
          details: { first_page_count: firstPageCount, active: active ?? "all" },
        }),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
