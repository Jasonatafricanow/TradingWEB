import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import {
  assertInventoryLocationInStoreScope,
  listInventory,
  stockIn,
  stockOut,
  adjustStock,
  setLowStockThreshold,
} from "@/services/admin/inventory-service"
import { API_MESSAGES } from "@/lib/api-messages"

// GET /api/admin/inventory
export async function GET(request: NextRequest | Request) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const searchParams = "nextUrl" in request && request.nextUrl ? request.nextUrl.searchParams : new URL(request.url).searchParams
    const scoped = await assertInventoryLocationInStoreScope(
      {
        storeId: searchParams.has("store_id") ? searchParams.get("store_id") : undefined,
        warehouseId: searchParams.has("warehouse_id") ? searchParams.get("warehouse_id") : undefined,
      },
      allowedStoreId,
    );
    const result = await listInventory({
      productId: searchParams.get("product_id") || undefined,
      variantId: searchParams.has("variant_id") ? searchParams.get("variant_id") : undefined,
      storeId: scoped.storeId,
      warehouseId: scoped.warehouseId,
    })
    return NextResponse.json(result)
  } catch (err) {
    return errorResponse(err)
  }
}

// POST /api/admin/inventory — 入库/出库/调整
export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request)
    const allowedStoreId = await resolveStaffStoreScope(user);
    const body = await request.json()
    const { action, product_id, variant_id, store_id, warehouse_id, quantity, note } = body as {
      action: "in" | "out" | "adjust"
      product_id: string
      variant_id?: string | null
      store_id?: string | null
      warehouse_id?: string | null
      quantity: number
      note?: string
      idempotency_key?: string
      idempotencyKey?: string
    }
    const idempotencyKey =
      body.idempotency_key
      || body.idempotencyKey
      || request.headers.get("idempotency-key")
      || null

    if (!product_id || quantity === undefined) {
      return NextResponse.json({ error: "product_id and quantity are required" }, { status: 400 })
    }
    if (!store_id && !warehouse_id) {
      return NextResponse.json({ error: API_MESSAGES.inventoryLocationRequired }, { status: 400 })
    }

    const scoped = await assertInventoryLocationInStoreScope(
      {
        storeId: store_id || null,
        warehouseId: warehouse_id || null,
        requireStoreBinding: true,
      },
      allowedStoreId,
    );

    const target = {
      productId: product_id,
      variantId: variant_id || null,
      storeId: scoped.storeId ?? null,
      warehouseId: scoped.warehouseId ?? null,
    }
    const options = {
      idempotencyKey,
      requireExplicitLocation: true,
      requireVariantIfMulti: true,
    }
    const actorId = user.staffId || user.id

    let result
    switch (action) {
      case "in":
        result = await stockIn(target, quantity, note, actorId, options)
        break
      case "out":
        result = await stockOut(target, quantity, note, actorId, options)
        break
      case "adjust":
        result = await adjustStock(target, quantity, note, actorId, options)
        break
      default:
        return NextResponse.json({ error: "action must be 'in', 'out', or 'adjust'" }, { status: 400 })
    }

    return NextResponse.json({ data: result })
  } catch (err) {
    if (err instanceof Error && (err as Error).message === "库存不足") {
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    return errorResponse(err)
  }
}

// PATCH /api/admin/inventory — 更新低库存预警阈值
export async function PATCH(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const body = (await request.json()) as {
      inventory_id?: unknown;
      low_stock_threshold?: unknown;
    };
    const inventoryId = typeof body.inventory_id === "string" ? body.inventory_id.trim() : "";
    const threshold = Number(body.low_stock_threshold);
    if (!inventoryId || !Number.isInteger(threshold) || threshold < 0) {
      return NextResponse.json(
        { error: API_MESSAGES.inventoryInvalidThreshold },
        { status: 400 },
      );
    }
    const data = await setLowStockThreshold(
      inventoryId,
      threshold,
      user.staffId || user.id,
      allowedStoreId,
    );
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}
