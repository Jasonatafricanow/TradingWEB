import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, ne, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { API_MESSAGES } from "@/lib/api-messages";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import {
  inventory,
  posPurchaseOrders,
  stockTransfers,
  stores,
  suppliers,
  warehouses,
} from "@/storage/database/shared/schema";
import {
  mutateLocationInventoryWithTx,
  type LocationInventoryMutationHooks,
} from "@/services/admin/location-inventory-service";

export async function listWarehouses(filter?: { type?: string; includeStats?: boolean }) {
  try {
    const query = filter?.type === "warehouse"
      ? db.select().from(warehouses).where(ne(warehouses.type, "supplier"))
      : filter?.type === "supplier"
        ? db.select().from(warehouses).where(eq(warehouses.type, "supplier"))
        : db.select().from(warehouses);
    const data = await query.orderBy(asc(warehouses.name));
    if (!filter?.includeStats || !data || data.length === 0) {
      return { data: data || [], error: null };
    }

    const whIds = data.map((w) => w.id);
    const placeholders = whIds.map(() => "?").join(",");

    const [stockRowsRaw] = await db.$client.execute(
      `SELECT
        i.warehouse_id,
        COUNT(CASE WHEN i.stock > 0 THEN 1 END) AS sku_count,
        COALESCE(SUM(i.stock), 0) AS total_units,
        COALESCE(SUM(CASE WHEN i.stock <= i.low_stock_threshold THEN 1 ELSE 0 END), 0) AS low_stock_count,
        COALESCE(SUM(i.stock * COALESCE(CAST(v.cost AS DECIMAL(12,2)), CAST(p.cost_price AS DECIMAL(12,2)), 0)), 0) AS cost_value
      FROM inventory i
      LEFT JOIN products p ON i.product_id = p.id
      LEFT JOIN product_variants v ON i.variant_id = v.id
      WHERE i.warehouse_id IN (${placeholders})
      GROUP BY i.warehouse_id`,
      whIds,
    );

    const [transferRowsRaw] = await db.$client.execute(
      `SELECT from_warehouse_id, to_warehouse_id
      FROM stock_transfers
      WHERE status IN ('pending', 'in_transit')
        AND (from_warehouse_id IN (${placeholders}) OR to_warehouse_id IN (${placeholders}))`,
      [...whIds, ...whIds],
    );

    const stockMap = new Map<string, { sku_count: number; total_units: number; low_stock_count: number; cost_value: number }>();
    for (const row of (stockRowsRaw || []) as Array<Record<string, unknown>>) {
      const whId = String(row.warehouse_id || "");
      stockMap.set(whId, {
        sku_count: Number(row.sku_count || 0),
        total_units: Number(row.total_units || 0),
        low_stock_count: Number(row.low_stock_count || 0),
        cost_value: Number(row.cost_value || 0),
      });
    }

    const outMap = new Map<string, number>();
    const inMap = new Map<string, number>();
    for (const row of (transferRowsRaw || []) as Array<{ from_warehouse_id?: string; to_warehouse_id?: string }>) {
      if (row.from_warehouse_id) outMap.set(row.from_warehouse_id, (outMap.get(row.from_warehouse_id) || 0) + 1);
      if (row.to_warehouse_id) inMap.set(row.to_warehouse_id, (inMap.get(row.to_warehouse_id) || 0) + 1);
    }

    return {
      data: data.map((w) => {
        const s = stockMap.get(w.id);
        return {
          ...w,
          sku_count: s?.sku_count ?? 0,
          total_units: s?.total_units ?? 0,
          low_stock_count: s?.low_stock_count ?? 0,
          cost_value: s?.cost_value ?? 0,
          open_transfers_out: outMap.get(w.id) ?? 0,
          open_transfers_in: inMap.get(w.id) ?? 0,
        };
      }),
      error: null,
    };
  } catch (error) {
    return { data: [], error };
  }
}

export async function listActiveWarehouseLocations() {
  return db
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.is_active, true), ne(warehouses.type, "supplier")))
    .orderBy(asc(warehouses.name));
}

export async function createWarehouse(input: { name: string; location?: string; type?: string }) {
  const name = String(input.name || "").trim();
  if (!name) throw new ValidationError("name is required");
  const whType = input.type === "supplier" ? "supplier" : "warehouse";
  const location = input.location?.trim() || null;
  const id = randomUUID();

  return db.transaction(async (tx) => {
    await tx.insert(warehouses).values({
      id,
      name,
      location,
      type: whType,
      is_active: true,
    });

    if (whType === "supplier") {
      const code = `SUP-WH-${id.replace(/-/g, "").slice(0, 12).toUpperCase()}`;
      await tx.insert(suppliers).values({
        id: randomUUID(),
        code,
        name,
        address: location,
        is_active: true,
        source_warehouse_id: id,
      });
    }

    const [data] = await tx.select().from(warehouses).where(eq(warehouses.id, id)).limit(1);
    return data;
  });
}

export async function updateWarehouse(
  id: string,
  input: { name?: string; location?: string; is_active?: boolean; type?: string },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(warehouses).where(eq(warehouses.id, id)).for("update").limit(1);
    if (!existing) throw new NotFoundError(API_MESSAGES.warehouseNotFound);

    const updates: Partial<typeof warehouses.$inferInsert> = {};
    if (input.name !== undefined) {
      const trimmed = input.name.trim();
      if (!trimmed) throw new ValidationError("name is required");
      updates.name = trimmed;
    }
    if (input.location !== undefined) updates.location = input.location?.trim() || null;
    if (input.is_active !== undefined) updates.is_active = Boolean(input.is_active);
    if (input.type !== undefined) updates.type = input.type === "supplier" ? "supplier" : "warehouse";

    const nextType = updates.type ?? existing.type;
    const isDeactivating = updates.is_active === false && existing.is_active !== false;
    const isConvertingToSupplier = nextType === "supplier" && existing.type !== "supplier";

    if ((isDeactivating && existing.type !== "supplier") || isConvertingToSupplier) {
      const [activeStore] = await tx
        .select({ id: stores.id })
        .from(stores)
        .where(and(eq(stores.warehouse_id, id), eq(stores.status, "active")))
        .limit(1);
      if (activeStore) {
        throw new ConflictError("该仓库仍关联活跃门店，请先解绑门店后再操作", "WAREHOUSE_IN_USE");
      }

      const [positiveStock] = await tx
        .select({ id: inventory.id })
        .from(inventory)
        .where(and(eq(inventory.warehouse_id, id), gt(inventory.stock, 0)))
        .limit(1);
      if (positiveStock) {
        throw new ConflictError("该仓库仍有剩余库存，请先调拨或清空库存后再操作", "WAREHOUSE_IN_USE");
      }

      const [openTransfer] = await tx
        .select({ id: stockTransfers.id })
        .from(stockTransfers)
        .where(and(
          or(eq(stockTransfers.from_warehouse_id, id), eq(stockTransfers.to_warehouse_id, id)),
          inArray(stockTransfers.status, ["pending", "in_transit"]),
        ))
        .limit(1);
      if (openTransfer) {
        throw new ConflictError("该仓库存在未完成的调拨单，无法停用或变更类型", "WAREHOUSE_IN_USE");
      }

      const [openPo] = await tx
        .select({ id: posPurchaseOrders.id })
        .from(posPurchaseOrders)
        .where(and(
          eq(posPurchaseOrders.location_id, id),
          inArray(posPurchaseOrders.status, ["draft", "ordered", "partially_received"]),
        ))
        .limit(1);
      if (openPo) {
        throw new ConflictError("该仓库存在未完成的采购单，无法停用或变更类型", "WAREHOUSE_IN_USE");
      }
    }

    if (Object.keys(updates).length > 0) {
      await tx.update(warehouses).set(updates).where(eq(warehouses.id, id));
    }

    const [linked] = await tx
      .select()
      .from(suppliers)
      .where(eq(suppliers.source_warehouse_id, id))
      .limit(1);

    if (nextType === "supplier") {
      if (!linked) {
        const code = `SUP-WH-${id.replace(/-/g, "").slice(0, 12).toUpperCase()}`;
        await tx.insert(suppliers).values({
          id: randomUUID(),
          code,
          name: updates.name ?? existing.name,
          address: updates.location !== undefined ? updates.location : existing.location,
          is_active: updates.is_active ?? existing.is_active,
          source_warehouse_id: id,
        });
      } else {
        const supplierUpdates: Partial<typeof suppliers.$inferInsert> = {};
        if (updates.name !== undefined) supplierUpdates.name = updates.name;
        if (updates.location !== undefined) supplierUpdates.address = updates.location;
        if (updates.is_active !== undefined) supplierUpdates.is_active = updates.is_active;
        else if (existing.type !== "supplier") supplierUpdates.is_active = updates.is_active ?? existing.is_active;
        if (Object.keys(supplierUpdates).length > 0) {
          supplierUpdates.updated_at = new Date();
          await tx.update(suppliers).set(supplierUpdates).where(eq(suppliers.id, linked.id));
        }
      }
    } else if (linked) {
      // Type switched from supplier to warehouse: deactivate linked supplier record and sync name/address
      const supplierUpdates: Partial<typeof suppliers.$inferInsert> = {
        is_active: false,
        updated_at: new Date(),
      };
      if (updates.name !== undefined) supplierUpdates.name = updates.name;
      if (updates.location !== undefined) supplierUpdates.address = updates.location;
      await tx.update(suppliers).set(supplierUpdates).where(eq(suppliers.id, linked.id));
    }

    const [data] = await tx.select().from(warehouses).where(eq(warehouses.id, id)).limit(1);
    return data;
  });
}

function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: string; errno?: number; cause?: { code?: string; errno?: number } };
  return candidate.code === "ER_DUP_ENTRY"
    || candidate.errno === 1062
    || candidate.cause?.code === "ER_DUP_ENTRY"
    || candidate.cause?.errno === 1062;
}

export async function restock(params: {
  supplierId: string;
  productId: string;
  variantId?: string | null;
  warehouseId?: string | null;
  storeId?: string | null;
  quantity: number;
  note?: string;
  operatorId?: string;
  idempotencyKey?: string | null;
  hooks?: LocationInventoryMutationHooks;
}) {
  if (!Number.isInteger(params.quantity) || params.quantity <= 0) {
    throw new ValidationError("quantity must be a positive integer");
  }

  const run = async () =>
    db.transaction(async (tx) => {
      const [supplier] = await tx
        .select()
        .from(suppliers)
        .where(or(eq(suppliers.id, params.supplierId), eq(suppliers.source_warehouse_id, params.supplierId)))
        .limit(1);

      if (!supplier) {
        throw new NotFoundError(API_MESSAGES.supplierNotFound);
      }
      if (!supplier.is_active) {
        throw new ValidationError(API_MESSAGES.supplierInactive);
      }

      const mutation = await mutateLocationInventoryWithTx(tx, {
        productId: params.productId,
        variantId: params.variantId ?? null,
        storeId: params.storeId ?? null,
        warehouseId: params.warehouseId ?? null,
        mode: "restock",
        quantity: params.quantity,
        note: params.note || `Restock from ${supplier.name} (${supplier.code})`,
        operatorId: params.operatorId ?? null,
        referenceType: "supplier",
        referenceId: supplier.id,
        idempotencyKey: params.idempotencyKey ?? null,
        requireExplicitLocation: true,
        requireVariantIfMulti: true,
      }, params.hooks);

      return {
        success: true,
        ...mutation,
      };
    });

  const cleanKey = params.idempotencyKey?.trim();
  try {
    return await run();
  } catch (error) {
    if (cleanKey && isDuplicateKeyError(error)) {
      return run();
    }
    throw error;
  }
}
