import { errorResponse, requireStaffRole } from "@/services/auth/auth-middleware";
import { exportPurchaseOrdersCsv } from "@/services/admin/purchase-order-service";

export async function GET(request: Request) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const { searchParams } = new URL(request.url);
    const poId = searchParams.get("id") || undefined;
    const csv = await exportPurchaseOrdersCsv({
      poId,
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
