import { NextResponse } from "next/server";
import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import {
  issueWebBatchReceiptApproval,
  listWebBatchReceiptApprovers,
  type BatchReceiptLineInput,
} from "@/services/admin/purchase-receipt-service";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    const data = await listWebBatchReceiptApprovers(id, {
      id: user.id,
      staffId: user.staffId,
      role: user.role,
      allowedStoreId,
    });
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

    const data = await issueWebBatchReceiptApproval(
      {
        purchase_order_id: id,
        approver_staff_id: String(body.approver_staff_id || ""),
        pin: String(body.pin || ""),
        warehouse_id: body.warehouse_id ? String(body.warehouse_id) : null,
        store_id: body.store_id ? String(body.store_id) : null,
        items: (Array.isArray(body.items) ? body.items : []) as BatchReceiptLineInput[],
      },
      {
        id: user.id,
        staffId: user.staffId,
        role: user.role,
        allowedStoreId,
      },
    );
    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
