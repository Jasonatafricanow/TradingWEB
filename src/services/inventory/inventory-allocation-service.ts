import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";

import {
  inventory,
  orderStockAllocations,
  inventoryTransactions,
} from "@/storage/database/shared/schema";
import type { DbTx } from "@/services/orders/order-pricing-service";

export interface InventoryLedgerRow {
  id: string;
  storeId: string | null;
  warehouseId?: string | null;
  stock: number;
}

export interface InventoryTransactionInput {
  productId: string;
  variantId: string | null;
  inventoryId?: string | null;
  storeId?: string | null;
  warehouseId?: string | null;
  quantity: number;
  beforeStock: number;
  afterStock: number;
  note: string;
  operatorId: string | null;
  referenceType: string;
  referenceId: string;
  type: "in" | "out";
}

export interface StockAllocationRow { id: string; inventoryId: string; quantity: number; restoredQuantity: number }
export interface InventoryAllocationRepository {
  saveAllocation(input: { orderId: string; inventoryId: string; productId: string; variantId: string | null; quantity: number }, tx: DbTx): Promise<void>;
  lockAllocations(orderId: string, productId: string, variantId: string | null, tx: DbTx): Promise<StockAllocationRow[]>;
  setRestoredQuantity(id: string, quantity: number, tx: DbTx): Promise<void>;
  lockInventoryRows(productId: string, variantId: string | null, tx: DbTx): Promise<InventoryLedgerRow[]>;
  setInventoryRowStock(id: string, stock: number, tx: DbTx): Promise<void>;
  insertTransaction(input: InventoryTransactionInput, tx: DbTx): Promise<void>;
  /** Creates (stock 0) and locks the store's own row for a product/variant; used only for shortfalls. */
  createStoreRow?(productId: string, variantId: string | null, storeId: string | null, tx: DbTx): Promise<InventoryLedgerRow>;
}

export interface InventoryAllocationInput {
  originalOrderId?: string;
  storeId: string | null;
  lines: Array<{
    productId: string;
    variantId: string | null;
    productType: string;
    title: string;
    quantity: number;
  }>;
  operatorId: string | null;
  referenceType: string;
  referenceId: string;
  note: string;
  /**
   * Record a sale that already happened even when stock no longer covers it (offline replay).
   * The missing units are taken from the preferred row, which goes negative, and reported back
   * as `shortfall` so the caller can open a reconciliation task. Online checkout never sets this.
   */
  allowShortfall?: boolean;
}

export interface InventoryAllocation {
  productId: string;
  variantId: string | null;
  quantity: number;
  beforeStock: number;
  afterStock: number;
  /** Units sold beyond net available stock (0 unless allowShortfall was set). */
  shortfall: number;
}

export class InventoryAllocationError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "InventoryAllocationError";
  }
}

const databaseInventoryRepository: InventoryAllocationRepository = {
  async saveAllocation(input, tx) {
    await tx.insert(orderStockAllocations).values({ id: randomUUID(), order_id: input.orderId, inventory_id: input.inventoryId, product_id: input.productId, variant_id: input.variantId, quantity: input.quantity });
  },
  async lockAllocations(orderId, productId, variantId, tx) {
    return tx.select({ id: orderStockAllocations.id, inventoryId: orderStockAllocations.inventory_id, quantity: orderStockAllocations.quantity, restoredQuantity: orderStockAllocations.restored_quantity }).from(orderStockAllocations).where(and(
      eq(orderStockAllocations.order_id, orderId), eq(orderStockAllocations.product_id, productId),
      variantId ? eq(orderStockAllocations.variant_id, variantId) : isNull(orderStockAllocations.variant_id),
    )).for("update");
  },
  async setRestoredQuantity(id, quantity, tx) {
    await tx.update(orderStockAllocations).set({ restored_quantity: quantity }).where(eq(orderStockAllocations.id, id));
  },
  async lockInventoryRows(productId, variantId, tx) {
    const condition = variantId
      ? and(eq(inventory.product_id, productId), eq(inventory.variant_id, variantId))
      : and(eq(inventory.product_id, productId), isNull(inventory.variant_id));
    const rows = await tx.select({
      id: inventory.id,
      storeId: inventory.store_id,
      warehouseId: inventory.warehouse_id,
      stock: inventory.stock,
    }).from(inventory).where(condition).for("update");
    return rows;
  },
  async setInventoryRowStock(id, stock, tx) {
    await tx.update(inventory).set({ stock, updated_at: new Date() }).where(eq(inventory.id, id));
  },
  async createStoreRow(productId, variantId, storeId, tx) {
    await tx.insert(inventory).values({
      id: randomUUID(), product_id: productId, variant_id: variantId, store_id: storeId, warehouse_id: null, stock: 0,
    }).onDuplicateKeyUpdate({ set: { updated_at: sql`${inventory.updated_at}` } });
    const [row] = await tx.select({
      id: inventory.id, storeId: inventory.store_id, warehouseId: inventory.warehouse_id, stock: inventory.stock,
    }).from(inventory).where(and(
      eq(inventory.product_id, productId),
      variantId ? eq(inventory.variant_id, variantId) : isNull(inventory.variant_id),
      storeId ? eq(inventory.store_id, storeId) : isNull(inventory.store_id),
      isNull(inventory.warehouse_id),
    )).for("update");
    if (!row) throw new InventoryAllocationError("INVENTORY_ROW_MISSING", "Store inventory row could not be created");
    return row;
  },
  async insertTransaction(input, tx) {
    await tx.insert(inventoryTransactions).values({
      id: randomUUID(),
      product_id: input.productId,
      variant_id: input.variantId,
      inventory_id: input.inventoryId ?? null,
      store_id: input.storeId ?? null,
      warehouse_id: input.warehouseId ?? null,
      type: input.type,
      quantity: input.quantity,
      before_stock: input.beforeStock,
      after_stock: input.afterStock,
      note: input.note,
      operator_id: input.operatorId,
      reference_type: input.referenceType,
      reference_id: input.referenceId,
    });
  },
};

function usableRows(rows: InventoryLedgerRow[], storeId: string | null): InventoryLedgerRow[] {
  return rows
    .filter((row) => storeId === null || row.storeId === storeId || row.storeId === null)
    .sort((left, right) => {
      const leftRank = storeId !== null && left.storeId === storeId ? 0 : 1;
      const rightRank = storeId !== null && right.storeId === storeId ? 0 : 1;
      return leftRank - rightRank || right.stock - left.stock;
    });
}

export async function allocateInventory(
  input: InventoryAllocationInput,
  repository: InventoryAllocationRepository = databaseInventoryRepository,
  tx: DbTx,
): Promise<InventoryAllocation[]> {
  const allocations: InventoryAllocation[] = [];

  for (const line of input.lines) {
    if (line.productType !== "physical") continue;
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new InventoryAllocationError("QUANTITY_INVALID", "Inventory quantity must be a positive integer");
    }

    const allRows = await repository.lockInventoryRows(line.productId, line.variantId, tx);
    const rows = usableRows(allRows, input.storeId);
    const available = rows.reduce((sum, row) => sum + row.stock, 0);
    if (available < line.quantity && !input.allowShortfall) {
      throw new InventoryAllocationError("INSUFFICIENT_INVENTORY", `Insufficient inventory: ${line.title}`);
    }
    const beforeStock = available;
    let remaining = line.quantity;
    const touchedRows: InventoryLedgerRow[] = [];
    for (const row of rows) {
      const taken = Math.min(row.stock, remaining);
      if (taken <= 0) continue;
      await repository.setInventoryRowStock(row.id, row.stock - taken, tx);
      row.stock -= taken;
      await repository.saveAllocation({ orderId: input.referenceId, inventoryId: row.id, productId: line.productId, variantId: line.variantId, quantity: taken }, tx);
      touchedRows.push(row);
      remaining -= taken;
    }
    // Only reachable with allowShortfall: the sale already happened, so the ledger must say so.
    // The store's own row carries the negative balance (created at 0 if the store had none), never a
    // shared warehouse row that online orders draw from. The allocation is saved like any other so a
    // later refund with restock returns the units to the same row.
    if (remaining > 0) {
      let target = rows.find((row) => (input.storeId !== null ? row.storeId === input.storeId : !row.warehouseId)) ?? null;
      if (!target) {
        if (!repository.createStoreRow) throw new InventoryAllocationError("INVENTORY_ROW_MISSING", "No store inventory row for shortfall");
        target = await repository.createStoreRow(line.productId, line.variantId, input.storeId, tx);
      }
      await repository.setInventoryRowStock(target.id, target.stock - remaining, tx);
      target.stock -= remaining;
      await repository.saveAllocation({ orderId: input.referenceId, inventoryId: target.id, productId: line.productId, variantId: line.variantId, quantity: remaining }, tx);
      if (!touchedRows.includes(target)) touchedRows.push(target);
    }
    // Measured against net availability (negative rows included), the same number a counter sale checks.
    const shortfall = Math.max(0, line.quantity - Math.max(0, available));

    const primaryRow = touchedRows[0] ?? null;
    const allocation = {
      productId: line.productId,
      variantId: line.variantId,
      quantity: line.quantity,
      beforeStock,
      afterStock: beforeStock - line.quantity,
      shortfall,
    };
    await repository.insertTransaction({
      ...allocation,
      inventoryId: primaryRow?.id ?? null,
      storeId: primaryRow?.storeId ?? input.storeId ?? null,
      warehouseId: primaryRow?.warehouseId ?? null,
      note: input.note,
      operatorId: input.operatorId,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      type: "out",
    }, tx);
    allocations.push(allocation);
  }

  return allocations;
}

export async function restoreInventory(
  input: InventoryAllocationInput,
  repository: InventoryAllocationRepository = databaseInventoryRepository,
  tx: DbTx,
): Promise<InventoryAllocation[]> {
  const restorations: InventoryAllocation[] = [];

  for (const line of input.lines) {
    if (line.productType !== "physical") continue;
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new InventoryAllocationError("QUANTITY_INVALID", "Inventory quantity must be a positive integer");
    }

    if (!input.originalOrderId) throw new InventoryAllocationError("ORIGINAL_ALLOCATION_REQUIRED", "Original order is required for inventory restoration");
    const allocations = await repository.lockAllocations(input.originalOrderId, line.productId, line.variantId, tx);
    if (allocations.reduce((sum, row) => sum + row.quantity - row.restoredQuantity, 0) < line.quantity) {
      throw new InventoryAllocationError("ORIGINAL_ALLOCATION_REQUIRED", "No sufficient original allocation; historical returns require manual inventory reconciliation");
    }
    const rows = await repository.lockInventoryRows(line.productId, line.variantId, tx);
    if (allocations.some(a => a.quantity > a.restoredQuantity && !rows.some(row => row.id === a.inventoryId))) {
      throw new InventoryAllocationError("INVENTORY_ROW_MISSING", "Original inventory location no longer exists");
    }
    const beforeStock = rows.reduce((sum, row) => sum + row.stock, 0);
    let remaining = line.quantity;
    const touchedRows: InventoryLedgerRow[] = [];
    for (const allocation of allocations) {
      const returned = Math.min(remaining, allocation.quantity - allocation.restoredQuantity);
      if (returned <= 0) continue;
      const row = rows.find(row => row.id === allocation.inventoryId)!;
      const nextStock = row.stock + returned;
      await repository.setInventoryRowStock(row.id, nextStock, tx);
      row.stock = nextStock;
      await repository.setRestoredQuantity(allocation.id, allocation.restoredQuantity + returned, tx);
      touchedRows.push(row);
      remaining -= returned;
    }

    const primaryRow = touchedRows[0] ?? null;
    const restoration = {
      productId: line.productId,
      variantId: line.variantId,
      quantity: line.quantity,
      beforeStock,
      afterStock: beforeStock + line.quantity,
      shortfall: 0,
    };
    await repository.insertTransaction({
      ...restoration,
      inventoryId: primaryRow?.id ?? null,
      storeId: primaryRow?.storeId ?? input.storeId ?? null,
      warehouseId: primaryRow?.warehouseId ?? null,
      note: input.note,
      operatorId: input.operatorId,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      type: "in",
    }, tx);
    restorations.push(restoration);
  }

  return restorations;
}
