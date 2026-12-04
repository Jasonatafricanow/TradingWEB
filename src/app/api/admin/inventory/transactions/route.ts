import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import {
  assertInventoryLocationInStoreScope,
  listTransactions,
} from "@/services/admin/inventory-service"
import { ForbiddenError } from "@/lib/errors"
import { API_MESSAGES } from "@/lib/api-messages"

// GET /api/admin/inventory/transactions
export async function GET(request: NextRequest | Request) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const params = "nextUrl" in request && request.nextUrl ? request.nextUrl.searchParams : new URL(request.url).searchParams
    const productId = params.get("product_id") || undefined
    const variantId = params.has("variant_id")
      ? (params.get("variant_id") || null)
      : undefined
    const warehouseId = params.has("warehouse_id")
      ? (params.get("warehouse_id") || null)
      : undefined
    const storeId = params.has("store_id")
      ? (params.get("store_id") || null)
      : undefined
    const locationScope = params.get("location_scope") === "exact" ? "exact" : "all"
    const unattributedOnly = params.get("unattributed_only") === "1" || params.get("unattributed_only") === "true"

    if (allowedStoreId && unattributedOnly) {
      throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
    }

    const scoped = await assertInventoryLocationInStoreScope(
      { storeId, warehouseId },
      allowedStoreId,
    );

    const result = await listTransactions(productId, variantId, {
      warehouseId: scoped.warehouseId,
      storeId: scoped.storeId,
      locationScope,
      unattributedOnly: allowedStoreId ? false : unattributedOnly,
    })
    return NextResponse.json(result)
  } catch (err) {
    return errorResponse(err)
  }
}
