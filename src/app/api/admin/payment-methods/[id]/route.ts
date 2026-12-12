import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { logActionSafely } from "@/services/admin/audit-service";
import { updatePaymentMethod, deletePaymentMethod } from "@/services/admin/payment-method-service";

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin"]);
    const user = await requireUser(request);
    if (user.role !== "admin") {
      throw new AuthError("Admin role required", 403);
    }
    const { id } = await params;
    const body = await request.json();

    const data = await updatePaymentMethod(id, {
      name: body.name,
      name_en: body.name_en,
      type: body.type,
      enabled: body.enabled,
      sort_order: body.sort_order,
    });

    if (!data) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    await logActionSafely({
      userId: user.id,
      action: "payment_method.update",
      entityType: "payment_method",
      entityId: id,
      details: { name: body.name, type: body.type, enabled: body.enabled },
    });

    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin"]);
    const user = await requireUser(request);
    if (user.role !== "admin") {
      throw new AuthError("Admin role required", 403);
    }
    const { id } = await params;

    await deletePaymentMethod(id);
    await logActionSafely({
      userId: user.id,
      action: "payment_method.delete",
      entityType: "payment_method",
      entityId: id,
    });
    return NextResponse.json({ success: true });
  } catch (err) {
    return errorResponse(err);
  }
}
