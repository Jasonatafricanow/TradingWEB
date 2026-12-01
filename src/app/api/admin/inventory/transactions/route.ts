import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { listTransactions } from "@/services/admin/inventory-service"

// GET /api/admin/inventory/transactions
export async function GET(request: NextRequest | Request) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    await requireUser(request)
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

    const result = await listTransactions(productId, variantId, {
      warehouseId,
      storeId,
      locationScope,
      unattributedOnly,
    })
    return NextResponse.json(result)
  } catch (err) {
    return errorResponse(err)
  }
}
