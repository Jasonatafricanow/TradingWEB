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
    let warehouseId = params.has("warehouse_id")
      ? (params.get("warehouse_id") || null)
      : undefined
    let storeId = params.has("store_id")
      ? (params.get("store_id") || null)
      : undefined
    let unattributedOnly = params.get("unattributed_only") === "1" || params.get("unattributed_only") === "true"
    const locationParam = params.get("location")
    if (locationParam && locationParam !== "all") {
      if (locationParam.startsWith("warehouse:")) {
        warehouseId = locationParam.slice("warehouse:".length)
      } else if (locationParam.startsWith("store:")) {
        storeId = locationParam.slice("store:".length)
      } else if (locationParam === "unattributed") {
        unattributedOnly = true
      }
    }
    const locationScope = params.get("location_scope") === "exact" ? "exact" : "all"
    const type = params.get("type") || undefined
    const referenceType = params.get("reference_type") || undefined
    const from = params.get("from") || undefined
    const to = params.get("to") || undefined
    const search = params.get("search") || undefined
    const pageRaw = params.get("page")
    const page = pageRaw ? Math.max(1, Number.parseInt(pageRaw, 10) || 1) : undefined
    const pageSizeRaw = params.get("pageSize")
    const pageSize = pageSizeRaw ? Math.min(200, Math.max(1, Number.parseInt(pageSizeRaw, 10) || 30)) : undefined
    const limitRaw = params.get("limit")
    const limit = limitRaw ? Math.min(500, Math.max(1, Number.parseInt(limitRaw, 10) || 100)) : 100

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
      ...(type ? { type } : {}),
      ...(referenceType ? { referenceType } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(search ? { search } : {}),
      ...(page ? { page } : {}),
      ...(pageSize ? { pageSize } : {}),
      ...(limitRaw ? { limit } : {}),
    })
    return NextResponse.json(result)
  } catch (err) {
    return errorResponse(err)
  }
}
