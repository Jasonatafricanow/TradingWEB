import { NextResponse } from "next/server";
import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import {
  listPurchaseOrderReceipts,
  receivePurchaseOrderBatch,
  type BatchReceiptLineInput,
} from "@/services/admin/purchase-receipt-service";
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
    const data = await listPurchaseOrderReceipts(id, allowedStoreId);
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    const body = (await request.json()) as Record<string, unknown>;
    const idempotencyKey =
      (body.idempotency_key ? String(body.idempotency_key) : null)
      || request.headers.get("idempotency-key")
      || "";
    if (!idempotencyKey.trim()) {
      throw new ValidationError("idempotency_key is required");
    }

    const result = await receivePurchaseOrderBatch(
      {
        purchase_order_id: id,
        warehouse_id: body.warehouse_id ? String(body.warehouse_id) : null,
        store_id: body.store_id ? String(body.store_id) : null,
        idempotency_key: idempotencyKey,
        approval_token: body.approval_token ? String(body.approval_token) : null,
        require_approval: true,
        notes: body.notes ? String(body.notes) : null,
        items: (Array.isArray(body.items) ? body.items : []) as BatchReceiptLineInput[],
      },
      { id: user.id, staffId: user.staffId, role: user.role, allowedStoreId },
    );

    return NextResponse.json({ data: result }, { status: result.deduplicated ? 200 : 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
