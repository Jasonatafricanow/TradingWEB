import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import {
  getSupplierInvoiceDetail,
  resolveSupplierInvoiceVariance,
} from "@/services/admin/supplier-invoice-service";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    const data = await getSupplierInvoiceDetail(id, allowedStoreId);
    return NextResponse.json({ data });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    const body = (await request.json()) as Record<string, unknown>;

    const data = await resolveSupplierInvoiceVariance(
      id,
      {
        resolution_note: String(body.resolution_note || ""),
        supervisor_approval_token:
          typeof body.supervisor_approval_token === "string" ? body.supervisor_approval_token : null,
      },
      { id: user.id, staffId: user.staffId ?? null, role: user.role ?? null, allowedStoreId },
    );

    return NextResponse.json({ success: true, data });
  } catch (error) {
    return errorResponse(error);
  }
}
