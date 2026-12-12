import { NextResponse } from "next/server";
import { IS_DEMO_MODE } from "@/config/constants";
import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import {
  createWebPurchaseOrder,
  getSkuInTransitSummary,
  listAdminPurchaseOrders,
  type PurchaseOrderLineInput,
} from "@/services/admin/purchase-order-service";
import { ValidationError } from "@/lib/errors";

export async function GET(request: Request) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const { searchParams } = new URL(request.url);
    if (IS_DEMO_MODE) {
      if (searchParams.get("summary") === "in_transit") {
        return NextResponse.json({ data: { in_transit_qty: 0, by_sku: [] } });
      }
      return NextResponse.json({ data: [], total: 0, page: 1, pageSize: 20 });
    }
    const allowedStoreId = await resolveStaffStoreScope(user);

    if (searchParams.get("summary") === "in_transit") {
      const data = await getSkuInTransitSummary({
        productId: searchParams.get("product_id") || undefined,
        variantId: searchParams.has("variant_id") ? (searchParams.get("variant_id") || null) : undefined,
        warehouseId: searchParams.has("warehouse_id") ? (searchParams.get("warehouse_id") || null) : undefined,
        allowedStoreId,
      });
      return NextResponse.json({ data });
    }

    const page = Number(searchParams.get("page"));
    const pageSize = Number(searchParams.get("pageSize"));
    const result = await listAdminPurchaseOrders({
      search: searchParams.get("search") || undefined,
      status: searchParams.get("status") || undefined,
      supplierId: searchParams.get("supplier_id") || undefined,
      locationId: searchParams.get("location_id") || undefined,
      allowedStoreId,
      etaFrom: searchParams.get("eta_from") || undefined,
      etaTo: searchParams.get("eta_to") || undefined,
      overdueOnly: searchParams.get("view") === "overdue" || searchParams.get("overdue") === "1",
      page: Number.isFinite(page) ? page : undefined,
      pageSize: Number.isFinite(pageSize) ? pageSize : undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const body = (await request.json()) as Record<string, unknown>;
    if (!body.supplier_id) throw new ValidationError("supplier_id is required");
    if (!body.location_id) throw new ValidationError("location_id is required");

    const idempotencyKey =
      (body.idempotency_key ? String(body.idempotency_key) : null)
      || request.headers.get("idempotency-key")
      || null;

    const result = await createWebPurchaseOrder(
      {
        supplier_id: String(body.supplier_id),
        location_id: String(body.location_id),
        store_id: body.store_id ? String(body.store_id) : null,
        status: body.status === "ordered" ? "ordered" : "draft",
        expected_arrival_at: body.expected_arrival_at ? String(body.expected_arrival_at) : null,
        payment_terms: body.payment_terms ? String(body.payment_terms) : null,
        currency: body.currency ? String(body.currency) : "MZN",
        notes: body.notes ? String(body.notes) : null,
        idempotency_key: idempotencyKey,
        items: (Array.isArray(body.items) ? body.items : []) as PurchaseOrderLineInput[],
      },
      { id: user.id, staffId: user.staffId, allowedStoreId },
    );

    return NextResponse.json({ data: result }, { status: result.deduplicated ? 200 : 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
