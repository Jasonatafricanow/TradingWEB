import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { API_MESSAGES, TIMELINE_MESSAGES } from "@/lib/api-messages";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { logAction } from "@/services/admin/audit-service";
import { mutateLocationInventoryWithTx } from "@/services/admin/location-inventory-service";
import { upsertOpenAdminTask } from "@/services/admin/task-service";
import { consumeApprovalToken, PosApprovalError } from "@/services/admin/pos-approval-service";
import { hashPosRequest } from "@/services/admin/pos-contracts";
import type { DbTx } from "@/services/orders/order-pricing-service";
import {
  posPurchaseOrderItems,
  posPurchaseOrders,
  posPurchaseReceiptItems,
  posPurchaseReceipts,
  products,
  productVariants,
  staff,
  stores,
  warehouses,
} from "@/storage/database/shared/schema";

export interface BatchReceiptActor {
  id?: string | null;
  staffId?: string | null;
  role?: string | null;
}

export interface BatchReceiptLineInput {
  purchase_order_item_id: string;
  accepted_qty: number;
  rejected_qty?: number;
  rejection_reason?: string | null;
  lot_number?: string | null;
}

export interface ReceivePurchaseOrderBatchInput {
  purchase_order_id: string;
  warehouse_id?: string | null;
  store_id?: string | null;
  idempotency_key: string;
  approval_token?: string | null;
  require_approval?: boolean;
  notes?: string | null;
  items: BatchReceiptLineInput[];
}

function cleanText(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  return trimmed || null;
}

function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: string; errno?: number; cause?: { code?: string; errno?: number } };
  return candidate.code === "ER_DUP_ENTRY"
    || candidate.errno === 1062
    || candidate.cause?.code === "ER_DUP_ENTRY"
    || candidate.cause?.errno === 1062;
}

function generateReceiptNumber(): string {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const suffix = randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase();
  return `REC-${ymd}-${suffix}`;
}

async function resolveReceiverStaffWithTx(tx: DbTx, actor: BatchReceiptActor) {
  if (actor.staffId) {
    const [row] = await tx
      .select({ id: staff.id, role: staff.role })
      .from(staff)
      .where(eq(staff.id, actor.staffId))
      .limit(1);
    if (row) return row;
  }
  if (actor.id) {
    const [row] = await tx
      .select({ id: staff.id, role: staff.role })
      .from(staff)
      .where(eq(staff.user_id, actor.id))
      .limit(1);
    if (row) return row;
  }
  throw new ValidationError(API_MESSAGES.poStaffCreatorRequired);
}

function normalizeBatchLines(rawItems: BatchReceiptLineInput[]) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new ValidationError(API_MESSAGES.poReceiptEmpty);
  }
  const seen = new Set<string>();
  const normalized = rawItems.map((line) => {
    const itemId = cleanText(line.purchase_order_item_id);
    if (!itemId) throw new ValidationError("purchase_order_item_id is required");
    if (seen.has(itemId)) throw new ValidationError(`Duplicate purchase_order_item_id in batch: ${itemId}`);
    seen.add(itemId);

    const acceptedQty = Number(line.accepted_qty ?? 0);
    const rejectedQty = Number(line.rejected_qty ?? 0);
    if (!Number.isInteger(acceptedQty) || acceptedQty < 0 || !Number.isInteger(rejectedQty) || rejectedQty < 0) {
      throw new ValidationError("accepted_qty and rejected_qty must be non-negative integers");
    }
    if (acceptedQty + rejectedQty <= 0) {
      throw new ValidationError(API_MESSAGES.poReceiptEmpty);
    }

    return {
      purchase_order_item_id: itemId,
      accepted_qty: acceptedQty,
      rejected_qty: rejectedQty,
      rejection_reason: cleanText(line.rejection_reason) || (rejectedQty > 0 ? "damaged" : null),
      lot_number: cleanText(line.lot_number),
    };
  });
  return normalized.sort((a, b) => a.purchase_order_item_id.localeCompare(b.purchase_order_item_id));
}

export async function listPurchaseOrderReceipts(poId: string) {
  const receipts = await db
    .select({
      receipt: posPurchaseReceipts,
      warehouse_name: warehouses.name,
      store_name: stores.name,
      received_by_name: staff.name,
    })
    .from(posPurchaseReceipts)
    .leftJoin(warehouses, eq(posPurchaseReceipts.warehouse_id, warehouses.id))
    .leftJoin(stores, eq(posPurchaseReceipts.store_id, stores.id))
    .leftJoin(staff, eq(posPurchaseReceipts.received_by, staff.id))
    .where(eq(posPurchaseReceipts.purchase_order_id, poId))
    .orderBy(desc(posPurchaseReceipts.received_at));

  if (receipts.length === 0) return [];
  const receiptIds = receipts.map((r) => r.receipt.id);
  const lines = await db
    .select({
      line: posPurchaseReceiptItems,
      product_title: products.title,
      variant_title: productVariants.title,
      variant_sku: productVariants.sku,
    })
    .from(posPurchaseReceiptItems)
    .innerJoin(products, eq(posPurchaseReceiptItems.product_id, products.id))
    .leftJoin(productVariants, eq(posPurchaseReceiptItems.variant_id, productVariants.id))
    .where(inArray(posPurchaseReceiptItems.receipt_id, receiptIds));

  const linesByReceipt = new Map<string, Array<Record<string, unknown>>>();
  for (const row of lines) {
    const arr = linesByReceipt.get(row.line.receipt_id) ?? [];
    arr.push({
      ...row.line,
      product_title: row.product_title,
      variant_title: row.variant_title,
      variant_sku: row.variant_sku,
    });
    linesByReceipt.set(row.line.receipt_id, arr);
  }

  return receipts.map((r) => ({
    ...r.receipt,
    warehouse_name: r.warehouse_name,
    store_name: r.store_name,
    received_by_name: r.received_by_name,
    items: linesByReceipt.get(r.receipt.id) ?? [],
  }));
}

async function fetchReceiptReplay(
  idempotencyKey: string,
  expectedPoId: string,
  normalizedLines: ReturnType<typeof normalizeBatchLines>,
  expectedWarehouseId: string | null,
) {
  const [existing] = await db
    .select()
    .from(posPurchaseReceipts)
    .where(eq(posPurchaseReceipts.idempotency_key, idempotencyKey))
    .limit(1);
  if (!existing) return null;

  if (existing.purchase_order_id !== expectedPoId) {
    throw new ConflictError(API_MESSAGES.poReceiptIdempotencyConflict);
  }
  if (expectedWarehouseId && existing.warehouse_id && existing.warehouse_id !== expectedWarehouseId) {
    throw new ConflictError(API_MESSAGES.poReceiptIdempotencyConflict);
  }

  const existingLines = await db
    .select()
    .from(posPurchaseReceiptItems)
    .where(eq(posPurchaseReceiptItems.receipt_id, existing.id));

  const reqSig = JSON.stringify(
    normalizedLines.map((l) => [l.purchase_order_item_id, l.accepted_qty, l.rejected_qty]),
  );
  const existingSig = JSON.stringify(
    [...existingLines]
      .sort((a, b) => a.purchase_order_item_id.localeCompare(b.purchase_order_item_id))
      .map((l) => [l.purchase_order_item_id, l.accepted_qty, l.rejected_qty]),
  );
  if (reqSig !== existingSig) {
    throw new ConflictError(API_MESSAGES.poReceiptIdempotencyConflict);
  }

  const [order] = await db
    .select()
    .from(posPurchaseOrders)
    .where(eq(posPurchaseOrders.id, expectedPoId))
    .limit(1);
  const poItems = await db
    .select()
    .from(posPurchaseOrderItems)
    .where(eq(posPurchaseOrderItems.purchase_order_id, expectedPoId));

  return {
    deduplicated: true,
    receipt: { ...existing, items: existingLines },
    order,
    items: poItems,
  };
}

export async function receivePurchaseOrderBatch(
  input: ReceivePurchaseOrderBatchInput,
  actor: BatchReceiptActor,
) {
  const idempotencyKey = cleanText(input.idempotency_key);
  if (!idempotencyKey) {
    throw new ValidationError(API_MESSAGES.invalidIdempotencyKey);
  }
  const normalizedLines = normalizeBatchLines(input.items);

  const preReplay = await fetchReceiptReplay(
    idempotencyKey,
    input.purchase_order_id,
    normalizedLines,
    cleanText(input.warehouse_id),
  );
  if (preReplay) return preReplay;

  try {
    return await db.transaction(async (tx) => {
      const receiverStaff = await resolveReceiverStaffWithTx(tx, actor);

      const [order] = await tx
        .select()
        .from(posPurchaseOrders)
        .where(eq(posPurchaseOrders.id, input.purchase_order_id))
        .for("update")
        .limit(1);
      if (!order) {
        throw new NotFoundError(API_MESSAGES.poNotFound);
      }
      if (order.status !== "ordered" && order.status !== "partially_received") {
        throw new ConflictError(API_MESSAGES.poNotReceivable);
      }

      const targetWarehouseId = cleanText(input.warehouse_id) ?? order.location_id ?? null;
      const targetStoreId = cleanText(input.store_id) ?? order.store_id ?? null;
      if (!targetWarehouseId && !targetStoreId) {
        throw new ValidationError(API_MESSAGES.inventoryLocationRequired);
      }

      if (targetWarehouseId) {
        const [wh] = await tx
          .select({ id: warehouses.id })
          .from(warehouses)
          .where(and(eq(warehouses.id, targetWarehouseId), eq(warehouses.is_active, true), ne(warehouses.type, "supplier")))
          .limit(1);
        if (!wh) throw new ValidationError(API_MESSAGES.inventoryLocationNotFound);
      }
      if (targetStoreId) {
        const [st] = await tx
          .select({ id: stores.id })
          .from(stores)
          .where(and(eq(stores.id, targetStoreId), eq(stores.status, "active")))
          .limit(1);
        if (!st) throw new ValidationError(API_MESSAGES.inventoryLocationNotFound);
      }

      let approvedByStaffId: string | null = null;
      if (input.approval_token || input.require_approval) {
        if (!input.approval_token || !targetStoreId) {
          throw new ForbiddenError(API_MESSAGES.poApprovalMismatch);
        }
        const resourceHash = hashPosRequest({
          purchase_order_id: order.id,
          warehouse_id: targetWarehouseId,
          store_id: targetStoreId,
          items: normalizedLines.map((l) => ({
            purchase_order_item_id: l.purchase_order_item_id,
            accepted_qty: l.accepted_qty,
            rejected_qty: l.rejected_qty,
          })),
        });
        try {
          const consumedApprover = await consumeApprovalToken(
            input.approval_token,
            "purchase_order_receive_batch",
            resourceHash,
            targetStoreId,
            tx,
          );
          if (consumedApprover === receiverStaff.id) {
            throw new ForbiddenError(API_MESSAGES.poApprovalMismatch);
          }
          approvedByStaffId = consumedApprover;
        } catch (err) {
          if (err instanceof PosApprovalError) {
            throw new ForbiddenError(API_MESSAGES.poApprovalMismatch);
          }
          throw err;
        }
      }

      const poItems = await tx
        .select()
        .from(posPurchaseOrderItems)
        .where(eq(posPurchaseOrderItems.purchase_order_id, order.id))
        .for("update");
      if (poItems.length === 0) {
        throw new ConflictError(API_MESSAGES.poItemsRequired);
      }
      const itemMap = new Map(poItems.map((i) => [i.id, i]));

      for (const line of normalizedLines) {
        const poItem = itemMap.get(line.purchase_order_item_id);
        if (!poItem) {
          throw new NotFoundError(`Purchase order item not found: ${line.purchase_order_item_id}`);
        }
        const remaining = poItem.ordered_qty - poItem.received_qty - poItem.rejected_qty;
        if (line.accepted_qty + line.rejected_qty > remaining) {
          throw new ConflictError(API_MESSAGES.poReceiptQtyExceedsRemaining);
        }
      }

      const receiptId = randomUUID();
      const receiptNumber = generateReceiptNumber();
      const now = new Date();
      await tx.insert(posPurchaseReceipts).values({
        id: receiptId,
        purchase_order_id: order.id,
        receipt_number: receiptNumber,
        warehouse_id: targetWarehouseId,
        store_id: targetStoreId,
        status: "completed",
        idempotency_key: idempotencyKey,
        received_by: receiverStaff.id,
        approved_by: approvedByStaffId,
        notes: cleanText(input.notes),
        received_at: now,
        created_at: now,
      });

      const receiptItemRows: Array<typeof posPurchaseReceiptItems.$inferInsert> = [];
      for (const line of normalizedLines) {
        const poItem = itemMap.get(line.purchase_order_item_id)!;
        let txId: string | null = null;
        if (line.accepted_qty > 0) {
          const invRes = await mutateLocationInventoryWithTx(tx, {
            productId: poItem.product_id,
            variantId: poItem.variant_id,
            storeId: targetStoreId,
            warehouseId: targetWarehouseId,
            mode: "in",
            quantity: line.accepted_qty,
            note: `PO ${order.number} receipt ${receiptNumber}${line.lot_number ? ` (Lot: ${line.lot_number})` : ""}`,
            operatorId: receiverStaff.id,
            referenceType: "purchase_receipt",
            referenceId: receiptId,
            idempotencyKey: `po-rec:${idempotencyKey}:${poItem.id}`,
            requireExplicitLocation: true,
            requireVariantIfMulti: false,
          });
          txId = invRes.transaction_id;
        }

        const nextReceived = poItem.received_qty + line.accepted_qty;
        const nextRejected = poItem.rejected_qty + line.rejected_qty;
        await tx
          .update(posPurchaseOrderItems)
          .set({
            received_qty: nextReceived,
            rejected_qty: nextRejected,
          })
          .where(eq(posPurchaseOrderItems.id, poItem.id));

        poItem.received_qty = nextReceived;
        poItem.rejected_qty = nextRejected;

        receiptItemRows.push({
          id: randomUUID(),
          receipt_id: receiptId,
          purchase_order_item_id: poItem.id,
          product_id: poItem.product_id,
          variant_id: poItem.variant_id,
          accepted_qty: line.accepted_qty,
          rejected_qty: line.rejected_qty,
          rejection_reason: line.rejection_reason,
          lot_number: line.lot_number,
          unit_cost: poItem.unit_cost,
          inventory_transaction_id: txId,
        });
      }

      await tx.insert(posPurchaseReceiptItems).values(receiptItemRows);

      const totalRejected = normalizedLines.reduce((sum, l) => sum + l.rejected_qty, 0);
      if (totalRejected > 0) {
        await upsertOpenAdminTask(tx, {
          task_type: "receipt_variance",
          source_type: "purchase_receipt",
          source_id: receiptId,
          store_id: targetStoreId,
          warehouse_id: targetWarehouseId,
          priority: "high",
          title: TIMELINE_MESSAGES.receiptVarianceTaskTitle(receiptNumber, totalRejected, order.number),
          details: {
            receipt_id: receiptId,
            receipt_number: receiptNumber,
            purchase_order_id: order.id,
            po_number: order.number,
            supplier_id: order.supplier_id,
            rejected_qty: totalRejected,
            link: `/admin/purchase-orders/${order.id}`,
          },
        });
      }

      const allSettled = poItems.every(
        (item) => item.received_qty + item.rejected_qty >= item.ordered_qty,
      );
      const nextStatus = allSettled ? "received" : "partially_received";

      await tx
        .update(posPurchaseOrders)
        .set({
          status: nextStatus,
          received_by: nextStatus === "received" ? receiverStaff.id : order.received_by,
          received_at: nextStatus === "received" ? now : order.received_at,
          updated_at: now,
        })
        .where(eq(posPurchaseOrders.id, order.id));

      await logAction(
        {
          userId: receiverStaff.id,
          action: "purchase_order.batch_receive",
          entityType: "purchase_order",
          entityId: order.id,
          details: {
            receipt_id: receiptId,
            receipt_number: receiptNumber,
            next_status: nextStatus,
            warehouse_id: targetWarehouseId,
            store_id: targetStoreId,
            approved_by: approvedByStaffId,
            items: normalizedLines,
          },
        },
        tx,
      );

      const [updatedOrder] = await tx
        .select()
        .from(posPurchaseOrders)
        .where(eq(posPurchaseOrders.id, order.id))
        .limit(1);

      return {
        deduplicated: false,
        receipt: {
          id: receiptId,
          purchase_order_id: order.id,
          receipt_number: receiptNumber,
          warehouse_id: targetWarehouseId,
          store_id: targetStoreId,
          status: "completed",
          received_by: receiverStaff.id,
          approved_by: approvedByStaffId,
          received_at: now,
          items: receiptItemRows,
        },
        order: updatedOrder,
        items: poItems,
      };
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const replay = await fetchReceiptReplay(
        idempotencyKey,
        input.purchase_order_id,
        normalizedLines,
        cleanText(input.warehouse_id),
      );
      if (replay) return replay;
    }
    throw error;
  }
}
