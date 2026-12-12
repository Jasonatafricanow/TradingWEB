import { NextRequest, NextResponse } from "next/server";
import { IS_DEMO_MODE } from "@/config/constants";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { ValidationError } from "@/lib/errors";
import {
  listLegacyRecordsForMatching,
  matchLegacyPurchaseOrder,
  matchLegacyWarehouse,
} from "@/services/admin/supplier-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    if (IS_DEMO_MODE) {
      return NextResponse.json({
        data: { unlinkedPurchaseOrders: [], candidateWarehouses: [], suppliers: [] },
      });
    }
    const data = await listLegacyRecordsForMatching();
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request).catch(() => null);
    const body = await request.json();
    const actor = { id: user?.id ?? null, staffId: user?.staffId ?? null };

    if (body.kind === "purchase_order") {
      if (!body.purchaseOrderId || !body.supplierId) {
        throw new ValidationError("purchaseOrderId and supplierId are required");
      }
      const data = await matchLegacyPurchaseOrder(
        { purchaseOrderId: String(body.purchaseOrderId), supplierId: String(body.supplierId) },
        actor,
      );
      return NextResponse.json({ data });
    }

    if (body.kind === "warehouse") {
      if (!body.warehouseId) {
        throw new ValidationError("warehouseId is required");
      }
      const data = await matchLegacyWarehouse(
        {
          warehouseId: String(body.warehouseId),
          supplierId: body.supplierId ? String(body.supplierId) : undefined,
          createNew: Boolean(body.createNew),
          supplierName: body.supplierName ? String(body.supplierName) : undefined,
          supplierCode: body.supplierCode ? String(body.supplierCode) : undefined,
        },
        actor,
      );
      return NextResponse.json({ data });
    }

    throw new ValidationError("Unsupported legacy match kind");
  } catch (err) {
    return errorResponse(err);
  }
}
