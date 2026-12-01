import { NextResponse } from "next/server";
import { API_MESSAGES } from "@/lib/api-messages";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { deleteProduct } from "@/services/admin/products-service";
import { getAdminProductDetail, updateAdminProduct } from "@/services/admin/product-edit-service";
import { logActionSafely } from "@/services/admin/audit-service";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const { id } = await params;
    const data = await getAdminProductDetail(id);
    if (!data) {
      return NextResponse.json({ error: API_MESSAGES.productNotFound }, { status: 404 });
    }
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const actor = await requireUser(request).catch(() => null);
    const { id } = await params;
    const body = (await request.json()) as Record<string, unknown>;

    const result = await updateAdminProduct(id, body, {
      id: actor?.id ?? null,
      staffId: actor?.staffId ?? null,
      email: actor?.email ?? null,
      name: actor?.name ?? null,
    });

    return NextResponse.json({
      data: result.data,
      variants: result.variants,
      changes: result.changes,
      inventory_adjustments: result.inventory_adjustments,
    });
  } catch (err) {
    console.error("[PUT /api/admin/products/[id]] 更新商品失败:", err);
    return errorResponse(err);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request).catch(() => null);
    const { id } = await params;

    await deleteProduct(id);
    await logActionSafely({
      userId: user?.staffId || user?.id || null,
      action: "product.delete",
      entityType: "product",
      entityId: id,
      details: { source: "admin_product_delete" },
    });
    return NextResponse.json({ success: true });
  } catch (err) {
    return errorResponse(err);
  }
}
