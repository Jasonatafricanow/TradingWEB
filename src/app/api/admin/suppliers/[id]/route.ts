import { NextRequest, NextResponse } from "next/server";
import { API_MESSAGES } from "@/lib/api-messages";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { getSupplierDetail, updateSupplier } from "@/services/admin/supplier-service";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    const data = await getSupplierDetail(id, allowedStoreId);
    if (!data) {
      return NextResponse.json({ error: API_MESSAGES.supplierNotFound }, { status: 404 });
    }
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request).catch(() => null);
    const { id } = await params;
    const body = await request.json();
    const data = await updateSupplier(id, body, {
      id: user?.id ?? null,
      staffId: user?.staffId ?? null,
    });
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}
