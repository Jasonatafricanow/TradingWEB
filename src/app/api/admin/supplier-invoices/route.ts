import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import {
  listSupplierInvoices,
  recordSupplierInvoice,
  type SupplierInvoiceLineInput,
} from "@/services/admin/supplier-invoice-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const sp =
      "nextUrl" in request && request.nextUrl
        ? request.nextUrl.searchParams
        : new URL(request.url).searchParams;

    const data = await listSupplierInvoices({
      supplierId: sp.get("supplier_id") || undefined,
      purchaseOrderId: sp.get("purchase_order_id") || undefined,
      status: sp.get("status") || undefined,
      dateFrom: sp.get("from") || undefined,
      dateTo: sp.get("to") || undefined,
      allowedStoreId,
    });
    return NextResponse.json({ data });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const body = (await request.json()) as Record<string, unknown>;

    const result = await recordSupplierInvoice(
      {
        supplier_id: typeof body.supplier_id === "string" ? body.supplier_id : null,
        purchase_order_id: String(body.purchase_order_id || ""),
        invoice_number: String(body.invoice_number || ""),
        currency: typeof body.currency === "string" ? body.currency : null,
        invoice_date: typeof body.invoice_date === "string" ? body.invoice_date : null,
        notes: typeof body.notes === "string" ? body.notes : null,
        idempotency_key: typeof body.idempotency_key === "string" ? body.idempotency_key : null,
        items: Array.isArray(body.items) ? (body.items as SupplierInvoiceLineInput[]) : [],
      },
      { id: user.id, staffId: user.staffId ?? null, role: user.role ?? null, allowedStoreId },
    );

    return NextResponse.json({ data: result }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
