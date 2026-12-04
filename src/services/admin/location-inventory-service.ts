import { randomUUID } from "node:crypto";
import { and, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { API_MESSAGES } from "@/lib/api-messages";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import type { DbTx } from "@/services/orders/order-pricing-service";
import {
  inventory,
  inventoryTransactions,
  products,
  productVariants,
  stores,
  warehouses,
} from "@/storage/database/shared/schema";

export type InventoryMutationMode = "in" | "out" | "adjust" | "set" | "restock";

export interface LocationInventoryMutationInput {
  inventoryId?: string;
  productId?: string;
  variantId?: string | null;
  storeId?: string | null;
  warehouseId?: string | null;
  mode: InventoryMutationMode;
  quantity: number;
  note?: string | null;
  operatorId?: string | null;
  referenceType?: string | null;
  referenceId?: string | null;
  idempotencyKey?: string | null;
  requireExplicitLocation?: boolean;
  requireVariantIfMulti?: boolean;
  /** Optimistic check: stock the caller last saw. A different current stock aborts with a conflict. */
  expectedStock?: number | null;
}

export interface LocationInventoryMutationResult {
  deduplicated: boolean;
  transaction_id: string;
  inventory_id: string;
  product_id: string;
  variant_id: string | null;
  store_id: string | null;
  warehouse_id: string | null;
  stock: number;
  before_stock: number;
  after_stock: number;
  delta: number;
}

export interface LocationInventoryMutationHooks {
  afterStockUpdateBeforeLedger?: (tx: DbTx) => Promise<void>;
}

function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: string; errno?: number; cause?: { code?: string; errno?: number } };
  return candidate.code === "ER_DUP_ENTRY"
    || candidate.errno === 1062
    || candidate.cause?.code === "ER_DUP_ENTRY"
    || candidate.cause?.errno === 1062;
}

function cleanOptionalId(value?: string | null): string | null {
  const trimmed = String(value ?? "").trim();
  return trimmed ? trimmed : null;
}

function mapTransactionToMutationResult(
  row: typeof inventoryTransactions.$inferSelect,
  deduplicated: boolean,
): LocationInventoryMutationResult {
  return {
    deduplicated,
    transaction_id: row.id,
    inventory_id: row.inventory_id ?? "",
    product_id: row.product_id,
    variant_id: row.variant_id ?? null,
    store_id: row.store_id ?? null,
    warehouse_id: row.warehouse_id ?? null,
    stock: row.after_stock,
    before_stock: row.before_stock,
    after_stock: row.after_stock,
    delta: row.after_stock - row.before_stock,
  };
}

function buildInventoryScopeWhere(target: {
  productId: string;
  variantId: string | null;
  storeId: string | null;
  warehouseId: string | null;
}) {
  return and(
    eq(inventory.product_id, target.productId),
    target.variantId === null ? isNull(inventory.variant_id) : eq(inventory.variant_id, target.variantId),
    target.storeId === null ? isNull(inventory.store_id) : eq(inventory.store_id, target.storeId),
    target.warehouseId === null ? isNull(inventory.warehouse_id) : eq(inventory.warehouse_id, target.warehouseId),
  );
}

async function lockOrCreateInventoryRow(
  tx: DbTx,
  target: {
    productId: string;
    variantId: string | null;
    storeId: string | null;
    warehouseId: string | null;
  },
  allowCreate: boolean,
) {
  const scopeWhere = buildInventoryScopeWhere(target);
  const [existing] = await tx.select().from(inventory).where(scopeWhere).for("update").limit(1);
  if (existing || !allowCreate) return existing ?? null;

  try {
    await tx.insert(inventory).values({
      id: randomUUID(),
      product_id: target.productId,
      variant_id: target.variantId,
      store_id: target.storeId,
      warehouse_id: target.warehouseId,
      stock: 0,
      low_stock_threshold: 0,
    });
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
  }

  const [createdOrLocked] = await tx.select().from(inventory).where(scopeWhere).for("update").limit(1);
  return createdOrLocked ?? null;
}

export async function resolveCanonicalLocationWithTx(
  tx: DbTx,
  target: { storeId: string | null; warehouseId: string | null },
): Promise<{ storeId: string | null; warehouseId: string | null }> {
  let storeId = cleanOptionalId(target.storeId);
  let warehouseId = cleanOptionalId(target.warehouseId);

  if (warehouseId && !storeId) {
    const owners = await tx
      .select({ id: stores.id })
      .from(stores)
      .where(and(eq(stores.warehouse_id, warehouseId), eq(stores.status, "active")))
      .limit(2);
    if (owners.length > 1) {
      throw new ConflictError("Warehouse belongs to more than one active store", "AMBIGUOUS_LOCATION_SCOPE");
    }
    if (owners.length === 1) {
      storeId = owners[0].id;
    }
  } else if (storeId && !warehouseId) {
    const [store] = await tx
      .select({ warehouse_id: stores.warehouse_id })
      .from(stores)
      .where(and(eq(stores.id, storeId), eq(stores.status, "active")))
      .limit(1);
    if (store?.warehouse_id) {
      warehouseId = store.warehouse_id;
    }
  }

  return { storeId, warehouseId };
}

export async function validateLocationAndSkuWithTx(
  tx: DbTx,
  params: {
    productId: string;
    variantId: string | null;
    storeId: string | null;
    warehouseId: string | null;
    requireExplicitLocation?: boolean;
    requireVariantIfMulti?: boolean;
  },
) {
  const [product] = await tx
    .select({ id: products.id, title: products.title, type: products.type })
    .from(products)
    .where(eq(products.id, params.productId))
    .limit(1);
  if (!product) {
    throw new NotFoundError(API_MESSAGES.productNotFound);
  }

  if (params.variantId) {
    const [variant] = await tx
      .select({ id: productVariants.id, product_id: productVariants.product_id })
      .from(productVariants)
      .where(and(eq(productVariants.id, params.variantId), eq(productVariants.product_id, params.productId)))
      .limit(1);
    if (!variant) {
      throw new ValidationError(API_MESSAGES.inventoryProductVariantMismatch);
    }
  } else if (params.requireVariantIfMulti) {
    const [anyVariant] = await tx
      .select({ id: productVariants.id })
      .from(productVariants)
      .where(eq(productVariants.product_id, params.productId))
      .limit(1);
    if (anyVariant) {
      throw new ValidationError(API_MESSAGES.inventoryVariantRequired);
    }
  }

  if (params.requireExplicitLocation && !params.warehouseId && !params.storeId) {
    throw new ValidationError(API_MESSAGES.inventoryLocationRequired);
  }

  if (params.warehouseId) {
    const [wh] = await tx
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(and(
        eq(warehouses.id, params.warehouseId),
        eq(warehouses.is_active, true),
        ne(warehouses.type, "supplier"),
      ))
      .limit(1);
    if (!wh) {
      throw new ValidationError(API_MESSAGES.inventoryLocationNotFound);
    }
  }

  if (params.storeId) {
    const [store] = await tx
      .select({ id: stores.id })
      .from(stores)
      .where(and(eq(stores.id, params.storeId), eq(stores.status, "active")))
      .limit(1);
    if (!store) {
      throw new ValidationError(API_MESSAGES.inventoryLocationNotFound);
    }
  }
}

export async function mutateLocationInventoryWithTx(
  tx: DbTx,
  input: LocationInventoryMutationInput,
  hooks?: LocationInventoryMutationHooks,
): Promise<LocationInventoryMutationResult> {
  const idempotencyKey = cleanOptionalId(input.idempotencyKey);
  if (idempotencyKey) {
    const [existingTx] = await tx
      .select()
      .from(inventoryTransactions)
      .where(eq(inventoryTransactions.idempotency_key, idempotencyKey))
      .limit(1);
    if (existingTx) {
      return mapTransactionToMutationResult(existingTx, true);
    }
  }

  const isDeltaIncrease = input.mode === "in" || input.mode === "restock";
  const isDeltaDecrease = input.mode === "out";
  if ((isDeltaIncrease || isDeltaDecrease) && (!Number.isInteger(input.quantity) || input.quantity <= 0)) {
    throw new ValidationError("quantity must be a positive integer");
  }
  if (!isDeltaIncrease && !isDeltaDecrease && (!Number.isInteger(input.quantity) || input.quantity < 0)) {
    throw new ValidationError("target stock must be a non-negative integer");
  }

  let invRec: typeof inventory.$inferSelect | null = null;
  if (input.inventoryId) {
    const [row] = await tx
      .select()
      .from(inventory)
      .where(eq(inventory.id, input.inventoryId))
      .for("update")
      .limit(1);
    if (!row) {
      throw new NotFoundError("Inventory record not found");
    }
    invRec = row;
  } else {
    const productId = cleanOptionalId(input.productId);
    if (!productId) {
      throw new ValidationError("productId is required");
    }
    const canonicalLocation = await resolveCanonicalLocationWithTx(tx, {
      storeId: cleanOptionalId(input.storeId),
      warehouseId: cleanOptionalId(input.warehouseId),
    });
    const target = {
      productId,
      variantId: cleanOptionalId(input.variantId),
      storeId: canonicalLocation.storeId,
      warehouseId: canonicalLocation.warehouseId,
    };
    await validateLocationAndSkuWithTx(tx, {
      ...target,
      requireExplicitLocation: input.requireExplicitLocation,
      requireVariantIfMulti: input.requireVariantIfMulti,
    });
    invRec = await lockOrCreateInventoryRow(tx, target, !isDeltaDecrease);
    if (!invRec) {
      throw new ConflictError(API_MESSAGES.inventoryStockInsufficient);
    }
  }

  const beforeStock = invRec.stock;
  if (
    input.expectedStock !== undefined &&
    input.expectedStock !== null &&
    Number.isInteger(input.expectedStock) &&
    input.expectedStock !== beforeStock
  ) {
    throw new ConflictError(
      `Stock changed from ${input.expectedStock} to ${beforeStock} since it was loaded; reload and adjust again`,
      "INVENTORY_CONFLICT",
      { expected_stock: input.expectedStock, current_stock: beforeStock, inventory_id: invRec.id },
    );
  }
  let afterStock = beforeStock;
  let recordedQty = 0;
  let txType = "adjust";

  if (isDeltaIncrease) {
    afterStock = beforeStock + input.quantity;
    recordedQty = input.quantity;
    txType = input.mode === "restock" ? "restock" : "in";
  } else if (isDeltaDecrease) {
    if (beforeStock < input.quantity) {
      throw new ConflictError(API_MESSAGES.inventoryStockInsufficient);
    }
    afterStock = beforeStock - input.quantity;
    recordedQty = input.quantity;
    txType = "out";
  } else {
    afterStock = input.quantity;
    recordedQty = Math.abs(afterStock - beforeStock);
    txType = "adjust";
  }

  await tx
    .update(inventory)
    .set({ stock: afterStock, updated_at: new Date() })
    .where(eq(inventory.id, invRec.id));

  if (hooks?.afterStockUpdateBeforeLedger) {
    await hooks.afterStockUpdateBeforeLedger(tx);
  }

  const txId = randomUUID();
  const txRecord = {
    id: txId,
    product_id: invRec.product_id,
    variant_id: invRec.variant_id,
    inventory_id: invRec.id,
    store_id: invRec.store_id,
    warehouse_id: invRec.warehouse_id,
    idempotency_key: idempotencyKey,
    type: txType,
    quantity: recordedQty,
    before_stock: beforeStock,
    after_stock: afterStock,
    note: input.note ?? null,
    operator_id: cleanOptionalId(input.operatorId),
    reference_type: cleanOptionalId(input.referenceType),
    reference_id: cleanOptionalId(input.referenceId),
  };

  await tx.insert(inventoryTransactions).values(txRecord);

  return {
    deduplicated: false,
    transaction_id: txId,
    inventory_id: invRec.id,
    product_id: invRec.product_id,
    variant_id: invRec.variant_id ?? null,
    store_id: invRec.store_id ?? null,
    warehouse_id: invRec.warehouse_id ?? null,
    stock: afterStock,
    before_stock: beforeStock,
    after_stock: afterStock,
    delta: afterStock - beforeStock,
  };
}

export async function runLocationInventoryMutation(
  input: LocationInventoryMutationInput,
  hooks?: LocationInventoryMutationHooks,
): Promise<LocationInventoryMutationResult> {
  const idempotencyKey = cleanOptionalId(input.idempotencyKey);
  if (idempotencyKey) {
    const [existingTx] = await db
      .select()
      .from(inventoryTransactions)
      .where(eq(inventoryTransactions.idempotency_key, idempotencyKey))
      .limit(1);
    if (existingTx) {
      return mapTransactionToMutationResult(existingTx, true);
    }
  }

  try {
    return await db.transaction((tx) => mutateLocationInventoryWithTx(tx, input, hooks));
  } catch (error) {
    if (idempotencyKey && isDuplicateKeyError(error)) {
      const [existingTx] = await db
        .select()
        .from(inventoryTransactions)
        .where(eq(inventoryTransactions.idempotency_key, idempotencyKey))
        .limit(1);
      if (existingTx) {
        return mapTransactionToMutationResult(existingTx, true);
      }
    }
    throw error;
  }
}
