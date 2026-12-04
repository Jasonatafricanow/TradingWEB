import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { API_MESSAGES, TIMELINE_MESSAGES } from "@/lib/api-messages";
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { logAction } from "@/services/admin/audit-service";
import { mutateLocationInventoryWithTx } from "@/services/admin/location-inventory-service";
import { upsertOpenAdminTask } from "@/services/admin/task-service";
import { consumeApprovalToken, PosApprovalError } from "@/services/admin/pos-approval-service";
import { hashOpaqueToken, issueOpaqueToken, verifyPosPin } from "@/services/admin/pos-operator-crypto";
import { reservePinAttempt } from "@/services/admin/pos-operator-session-service";
import { hashPosRequest } from "@/services/admin/pos-contracts";
import type { DbTx } from "@/services/orders/order-pricing-service";
import {
  posApprovalTokens,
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
  allowedStoreId?: string | null;
}

const APPROVAL_TTL_MS = 5 * 60 * 1000;

function assertPoStoreScope(orderStoreId: string | null | undefined, allowedStoreId?: string | null) {
  if (allowedStoreId && orderStoreId !== allowedStoreId) {
    throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
  }
}

async function resolveAndValidateReceiptLocationWithTx(
  tx: DbTx,
  order: { store_id: string | null; location_id: string | null },
  input: { warehouse_id?: string | null; store_id?: string | null },
  allowedStoreId?: string | null,
) {
  assertPoStoreScope(order.store_id, allowedStoreId);
  const requestedStoreId = cleanText(input.store_id);
  if (order.store_id && requestedStoreId && requestedStoreId !== order.store_id) {
    throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
  }

  const targetStoreId = requestedStoreId ?? order.store_id ?? null;
  const targetWarehouseId = cleanText(input.warehouse_id) ?? order.location_id ?? null;
  if (!targetWarehouseId && !targetStoreId) {
    throw new ValidationError(API_MESSAGES.inventoryLocationRequired);
  }
  if (allowedStoreId && !targetStoreId) {
    throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
  }
  assertPoStoreScope(targetStoreId, allowedStoreId);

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

  if (targetWarehouseId) {
    const ownerStores = await tx
      .select({ id: stores.id })
      .from(stores)
      .where(and(eq(stores.warehouse_id, targetWarehouseId), eq(stores.status, "active")));
    if (ownerStores.length > 0) {
      if (allowedStoreId && !ownerStores.some((s) => s.id === allowedStoreId)) {
        throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
      }
      if (!targetStoreId || !ownerStores.some((s) => s.id === targetStoreId)) {
        throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
      }
    }
  }

  return {
    targetWarehouseId,
    targetStoreId,
    approvalScopeId: targetStoreId ?? targetWarehouseId ?? "",
  };
}

function isApproverEligibleForOrder(
  candidate: { id: string; role: string; store_id: string | null; is_active: boolean },
  orderStoreId: string | null,
  receiverStaffId: string,
): boolean {
  if (!candidate.is_active || candidate.id === receiverStaffId) return false;
  if (candidate.role !== "admin" && candidate.role !== "manager") return false;
  if (orderStoreId) {
    return candidate.store_id === orderStoreId || (candidate.role === "admin" && !candidate.store_id);
  }
  return !candidate.store_id || candidate.role === "admin";
}

/**
 * Dual control needs a second admin/manager with a POS PIN. A shop with a single manager has
 * none, so an admin/manager receiver may then receive alone (recorded with approved_by = null).
 */
async function canSelfReceiveWithTx(
  tx: DbTx,
  receiver: { id: string; role: string },
  orderStoreId: string | null,
): Promise<boolean> {
  if (receiver.role !== "admin" && receiver.role !== "manager") return false;
  const candidates = await tx
    .select({
      id: staff.id,
      role: staff.role,
      store_id: staff.store_id,
      is_active: staff.is_active,
      pos_pin_hash: staff.pos_pin_hash,
    })
    .from(staff)
    .where(and(eq(staff.is_active, true), inArray(staff.role, ["admin", "manager"])));
  return !candidates.some(
    (c) => Boolean(c.pos_pin_hash) && isApproverEligibleForOrder(c, orderStoreId, receiver.id),
  );
}

function buildBatchReceiptResourceHash(input: {
  purchase_order_id: string;
  warehouse_id: string | null;
  store_id: string | null;
  items: Array<{
    purchase_order_item_id: string;
    accepted_qty: number;
    rejected_qty: number;
  }>;
}): string {
  return hashPosRequest({
    purchase_order_id: input.purchase_order_id,
    warehouse_id: input.warehouse_id,
    store_id: input.store_id,
    items: input.items.map((l) => ({
      purchase_order_item_id: l.purchase_order_item_id,
      accepted_qty: l.accepted_qty,
      rejected_qty: l.rejected_qty,
    })),
  });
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

export async function listPurchaseOrderReceipts(poId: string, allowedStoreId: string | null = null) {
  if (allowedStoreId) {
    const [orderScope] = await db
      .select({ id: posPurchaseOrders.id, store_id: posPurchaseOrders.store_id })
      .from(posPurchaseOrders)
      .where(eq(posPurchaseOrders.id, poId))
      .limit(1);
    if (!orderScope) throw new NotFoundError(API_MESSAGES.poNotFound);
    assertPoStoreScope(orderScope.store_id, allowedStoreId);
  }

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
  const approverIds = Array.from(
    new Set(receipts.map((r) => r.receipt.approved_by).filter((id): id is string => Boolean(id))),
  );
  const approverNameMap = new Map<string, string>();
  if (approverIds.length > 0) {
    const approverRows = await db
      .select({ id: staff.id, name: staff.name })
      .from(staff)
      .where(inArray(staff.id, approverIds));
    for (const row of approverRows) {
      approverNameMap.set(row.id, row.name);
    }
  }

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
    approved_by_name: r.receipt.approved_by ? (approverNameMap.get(r.receipt.approved_by) ?? null) : null,
    items: linesByReceipt.get(r.receipt.id) ?? [],
  }));
}

export async function listWebBatchReceiptApprovers(poId: string, actor: BatchReceiptActor) {
  const [order] = await db
    .select({
      id: posPurchaseOrders.id,
      store_id: posPurchaseOrders.store_id,
      location_id: posPurchaseOrders.location_id,
    })
    .from(posPurchaseOrders)
    .where(eq(posPurchaseOrders.id, poId))
    .limit(1);
  if (!order) throw new NotFoundError(API_MESSAGES.poNotFound);
  assertPoStoreScope(order.store_id, actor.allowedStoreId);

  const { receiver, selfReceiveAllowed } = await db.transaction(async (tx) => {
    const r = await resolveReceiverStaffWithTx(tx, actor);
    return { receiver: r, selfReceiveAllowed: await canSelfReceiveWithTx(tx, r, order.store_id ?? null) };
  });
  const candidates = await db
    .select({
      id: staff.id,
      name: staff.name,
      role: staff.role,
      store_id: staff.store_id,
      is_active: staff.is_active,
      pos_pin_hash: staff.pos_pin_hash,
    })
    .from(staff)
    .where(and(eq(staff.is_active, true), inArray(staff.role, ["admin", "manager"])));

  return {
    receiver_staff_id: receiver.id,
    self_receive_allowed: selfReceiveAllowed,
    store_id: order.store_id,
    warehouse_id: order.location_id,
    approvers: candidates
      .filter((c) => isApproverEligibleForOrder(c, order.store_id ?? null, receiver.id))
      .map((c) => ({
        id: c.id,
        name: c.name,
        role: c.role,
        has_pin: Boolean(c.pos_pin_hash),
      })),
  };
}

export async function issueWebBatchReceiptApproval(
  input: {
    purchase_order_id: string;
    approver_staff_id: string;
    pin: string;
    warehouse_id?: string | null;
    store_id?: string | null;
    items: BatchReceiptLineInput[];
  },
  actor: BatchReceiptActor,
) {
  const approverStaffId = cleanText(input.approver_staff_id);
  const pin = String(input.pin ?? "").trim();
  if (!approverStaffId) throw new ValidationError("approver_staff_id is required");
  if (!/^\d{4,8}$/.test(pin)) {
    throw new ForbiddenError(API_MESSAGES.poApproverInvalidPin);
  }

  const normalizedLines = normalizeBatchLines(input.items);

  const [order] = await db
    .select()
    .from(posPurchaseOrders)
    .where(eq(posPurchaseOrders.id, input.purchase_order_id))
    .limit(1);
  if (!order) throw new NotFoundError(API_MESSAGES.poNotFound);
  assertPoStoreScope(order.store_id, actor.allowedStoreId);
  if (order.status !== "ordered" && order.status !== "partially_received") {
    throw new ConflictError(API_MESSAGES.poNotReceivable);
  }

  const now = new Date();
  type PinCheckOutcome =
    | { code: "not_eligible" | "pin_missing" | "pin_locked" | "pin_invalid" }
    | { code: "ok"; approver: { id: string; name: string; role: string } };
  let resolvedLocation!: { targetWarehouseId: string | null; targetStoreId: string | null; approvalScopeId: string };
  let receiverId!: string;

  const pinErrorOutcome = await db.transaction(async (tx): Promise<PinCheckOutcome> => {
    resolvedLocation = await resolveAndValidateReceiptLocationWithTx(
      tx,
      order,
      { warehouse_id: input.warehouse_id, store_id: input.store_id },
      actor.allowedStoreId,
    );
    const receiver = await resolveReceiverStaffWithTx(tx, actor);
    receiverId = receiver.id;
    if (approverStaffId === receiver.id) {
      throw new ForbiddenError(API_MESSAGES.poApproverSelfForbidden);
    }

    const [approver] = await tx
      .select({
        id: staff.id,
        name: staff.name,
        role: staff.role,
        store_id: staff.store_id,
        is_active: staff.is_active,
        pos_pin_hash: staff.pos_pin_hash,
        pos_pin_failed_attempts: staff.pos_pin_failed_attempts,
        pos_pin_last_failed_at: staff.pos_pin_last_failed_at,
        pos_pin_locked_until: staff.pos_pin_locked_until,
      })
      .from(staff)
      .where(eq(staff.id, approverStaffId))
      .for("update")
      .limit(1);

    if (!approver || !isApproverEligibleForOrder(approver, resolvedLocation.targetStoreId, receiverId)) {
      return { code: "not_eligible" as const };
    }
    if (!approver.pos_pin_hash) {
      return { code: "pin_missing" as const };
    }

    const reservation = reservePinAttempt(
      {
        pinFailedAttempts: approver.pos_pin_failed_attempts || 0,
        pinLastFailedAt: approver.pos_pin_last_failed_at,
        pinLockedUntil: approver.pos_pin_locked_until,
      },
      now,
    );
    if (!reservation.allowed) {
      return { code: "pin_locked" as const };
    }

    const valid = verifyPosPin(pin, approver.pos_pin_hash);
    await tx
      .update(staff)
      .set({
        pos_pin_failed_attempts: valid ? 0 : reservation.state.pinFailedAttempts,
        pos_pin_last_failed_at: valid ? null : now,
        pos_pin_locked_until: valid ? null : reservation.state.pinLockedUntil,
      })
      .where(eq(staff.id, approver.id));

    if (!valid) {
      return {
        code: reservation.attempt >= 5 ? ("pin_locked" as const) : ("pin_invalid" as const),
      };
    }

    return {
      code: "ok" as const,
      approver: { id: approver.id, name: approver.name, role: approver.role },
    };
  });

  if (pinErrorOutcome.code !== "ok") {
    if (pinErrorOutcome.code === "not_eligible") {
      throw new ForbiddenError(API_MESSAGES.poApproverNotEligible);
    }
    if (pinErrorOutcome.code === "pin_missing") {
      throw new ForbiddenError(API_MESSAGES.poApproverPinMissing);
    }
    if (pinErrorOutcome.code === "pin_locked") {
      throw new AppError(API_MESSAGES.poApproverPinLocked, 429, "PIN_LOCKED");
    }
    throw new ForbiddenError(API_MESSAGES.poApproverInvalidPin);
  }

  const resourceHash = buildBatchReceiptResourceHash({
    purchase_order_id: order.id,
    warehouse_id: resolvedLocation.targetWarehouseId,
    store_id: resolvedLocation.targetStoreId,
    items: normalizedLines,
  });
  const rawToken = issueOpaqueToken();
  const expiresAt = new Date(now.getTime() + APPROVAL_TTL_MS);

  await db.insert(posApprovalTokens).values({
    id: randomUUID(),
    token_hash: hashOpaqueToken(rawToken),
    operation: "purchase_order_receive_batch",
    resource_hash: resourceHash.toLowerCase(),
    approved_by: pinErrorOutcome.approver.id,
    store_id: resolvedLocation.approvalScopeId,
    expires_at: expiresAt,
    consumed_at: null,
    created_at: now,
  });

  return {
    approval_token: rawToken,
    expires_at: expiresAt.toISOString(),
    approved_by: pinErrorOutcome.approver,
  };
}

async function fetchReceiptReplay(
  idempotencyKey: string,
  expectedPoId: string,
  normalizedLines: ReturnType<typeof normalizeBatchLines>,
  expectedWarehouseId: string | null,
  allowedStoreId?: string | null,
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

  const [order] = await db
    .select()
    .from(posPurchaseOrders)
    .where(eq(posPurchaseOrders.id, expectedPoId))
    .limit(1);
  assertPoStoreScope(order?.store_id, allowedStoreId);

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
    actor.allowedStoreId,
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
      assertPoStoreScope(order.store_id, actor.allowedStoreId);
      if (order.status !== "ordered" && order.status !== "partially_received") {
        throw new ConflictError(API_MESSAGES.poNotReceivable);
      }

      const { targetWarehouseId, targetStoreId, approvalScopeId } =
        await resolveAndValidateReceiptLocationWithTx(
          tx,
          order,
          { warehouse_id: input.warehouse_id, store_id: input.store_id },
          actor.allowedStoreId,
        );

      const approvalToken = cleanText(input.approval_token);
      let approvedByStaffId: string | null = null;
      let selfReceived = false;
      if (!approvalToken) {
        if (!(await canSelfReceiveWithTx(tx, receiverStaff, targetStoreId))) {
          throw new ForbiddenError(API_MESSAGES.poApproverRequired);
        }
        selfReceived = true;
      } else if (!approvalScopeId) {
        throw new ForbiddenError(API_MESSAGES.poApproverRequired);
      }
      const resourceHash = buildBatchReceiptResourceHash({
        purchase_order_id: order.id,
        warehouse_id: targetWarehouseId,
        store_id: targetStoreId,
        items: normalizedLines,
      });
      if (approvalToken) {
        try {
          const consumedApprover = await consumeApprovalToken(
            approvalToken,
            "purchase_order_receive_batch",
            resourceHash,
            approvalScopeId,
            tx,
          );
          if (consumedApprover === receiverStaff.id) {
            throw new ForbiddenError(API_MESSAGES.poApproverSelfForbidden);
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
            self_received_without_second_approver: selfReceived,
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
        actor.allowedStoreId,
      );
      if (replay) return replay;
    }
    throw error;
  }
}
