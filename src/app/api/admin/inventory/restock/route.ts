import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import { assertInventoryLocationInStoreScope } from "@/services/admin/inventory-service"
import { restock } from "@/services/admin/warehouse-service"
import { API_MESSAGES } from "@/lib/api-messages"

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request)
    const allowedStoreId = await resolveStaffStoreScope(user)
    const body = await request.json()
    const { supplierId, productId, variantId, warehouseId, storeId, quantity, note } = body
    const idempotencyKey =
      body.idempotencyKey
      || body.idempotency_key
      || request.headers.get("idempotency-key")
      || null

    if (!supplierId) return NextResponse.json({ error: "supplierId is required" }, { status: 400 })
    if (!productId) return NextResponse.json({ error: "productId is required" }, { status: 400 })
    if (!warehouseId && !storeId) {
      return NextResponse.json({ error: API_MESSAGES.inventoryLocationRequired }, { status: 400 })
    }
    if (!quantity || quantity < 1) return NextResponse.json({ error: "quantity must be >= 1" }, { status: 400 })

    const scoped = await assertInventoryLocationInStoreScope(
      {
        storeId: storeId || null,
        warehouseId: warehouseId || null,
        requireStoreBinding: true,
      },
      allowedStoreId,
    )

    const result = await restock({
      supplierId,
      productId,
      variantId: variantId || null,
      warehouseId: scoped.warehouseId ?? null,
      storeId: scoped.storeId ?? null,
      quantity,
      note,
      operatorId: user.staffId || user.id,
      idempotencyKey,
    })
    return NextResponse.json(result)
  } catch (err) {
    return errorResponse(err)
  }
}
