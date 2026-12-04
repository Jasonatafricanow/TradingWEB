import { NextResponse } from "next/server";
import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import {
  cancelPurchaseOrder,
  confirmPurchaseOrder,
  getAdminPurchaseOrderDetail,
  updateDraftPurchaseOrder,
  type PurchaseOrderLineInput,
} from "@/services/admin/purchase-order-service";
import { ValidationError } from "@/lib/errors";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    const data = await getAdminPurchaseOrderDetail(id, allowedStoreId);
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    const body = (await request.json()) as Record<string, unknown>;

    const data = await updateDraftPurchaseOrder(
      id,
      {
        ...(body.supplier_id !== undefined ? { supplier_id: String(body.supplier_id) } : {}),
        ...(body.location_id !== undefined ? { location_id: String(body.location_id) } : {}),
        ...(body.store_id !== undefined ? { store_id: body.store_id ? String(body.store_id) : null } : {}),
        ...(body.expected_arrival_at !== undefined
          ? { expected_arrival_at: body.expected_arrival_at ? String(body.expected_arrival_at) : null }
          : {}),
        ...(body.payment_terms !== undefined ? { payment_terms: body.payment_terms ? String(body.payment_terms) : null } : {}),
        ...(body.currency !== undefined ? { currency: body.currency ? String(body.currency) : null } : {}),
        ...(body.notes !== undefined ? { notes: body.notes ? String(body.notes) : null } : {}),
        ...(Array.isArray(body.items) ? { items: body.items as PurchaseOrderLineInput[] } : {}),
      },
      { id: user.id, staffId: user.staffId, allowedStoreId },
    );

    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action || "").trim();

    if (action === "confirm") {
      const data = await confirmPurchaseOrder(id, { id: user.id, staffId: user.staffId, allowedStoreId });
      return NextResponse.json({ data });
    }
    if (action === "cancel") {
      const data = await cancelPurchaseOrder(
        id,
        body.reason ? String(body.reason) : null,
        { id: user.id, staffId: user.staffId, allowedStoreId },
      );
      return NextResponse.json({ data });
    }

    throw new ValidationError("action must be 'confirm' or 'cancel'");
  } catch (err) {
    return errorResponse(err);
  }
}
