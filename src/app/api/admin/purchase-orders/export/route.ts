import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { exportPurchaseOrdersCsv } from "@/services/admin/purchase-order-service";

export async function GET(request: Request) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { searchParams } = new URL(request.url);
    const poId = searchParams.get("id") || undefined;
    const csv = await exportPurchaseOrdersCsv({
      poId,
      allowedStoreId,
      search: searchParams.get("search") || undefined,
      status: searchParams.get("status") || undefined,
      supplierId: searchParams.get("supplier_id") || undefined,
      locationId: searchParams.get("location_id") || undefined,
      etaFrom: searchParams.get("eta_from") || undefined,
      etaTo: searchParams.get("eta_to") || undefined,
      overdueOnly: searchParams.get("view") === "overdue" || searchParams.get("overdue") === "1",
    });
    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${poId ? `po-${poId}` : "purchase-orders"}.csv"`,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
