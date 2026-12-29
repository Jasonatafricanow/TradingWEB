import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { API_MESSAGES, TIMELINE_MESSAGES } from "@/lib/api-messages";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { logAction } from "@/services/admin/audit-service";
import { consumeApprovalToken, PosApprovalError } from "@/services/admin/pos-approval-service";
import { hashPosRequest } from "@/services/admin/pos-contracts";
import { upsertOpenAdminTask } from "@/services/admin/task-service";
import {
  adminTasks,
  posPurchaseOrderItems,
  posPurchaseOrders,
  posPurchaseReceiptItems,
  posPurchaseReceipts,
  products,
  productVariants,
  staff,
  supplierInvoiceItems,
  supplierInvoices,
  suppliers,
} from "@/storage/database/shared/schema";

export interface SupplierInvoiceLineInput {
  purchase_order_item_id: string;
  billed_qty: number | string;
  billed_unit_price: number | string;
}

interface CreateSupplierInvoiceInput {
  supplier_id?: string | null;
  purchase_order_id: string;
  invoice_number: string;
  currency?: string | null;
  invoice_date?: string | Date | null;
  notes?: string | null;
  idempotency_key?: string | null;
  items: SupplierInvoiceLineInput[];
}

interface InvoiceActor {
  id?: string | null;
  staffId?: string | null;
  role?: string | null;
  allowedStoreId?: string | null;
}

function assertPoStoreScope(orderStoreId: string | null | undefined, allowedStoreId?: string | null) {
  if (allowedStoreId && orderStoreId !== allowedStoreId) {
    throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
  }
}

export function parseInvoiceDateInput(
  raw: string | Date | null | undefined,
  fallback: Date = new Date(),
): Date {
  if (raw === undefined || raw === null) return fallback;
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) {
      throw new ValidationError(API_MESSAGES.supplierInvoiceDateInvalid);
    }
    return raw;
  }
  const trimmed = String(raw).trim();
  if (!trimmed) return fallback;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00.000Z` : trimmed;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError(API_MESSAGES.supplierInvoiceDateInvalid);
  }
  return parsed;
}

function cleanText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  return trimmed || null;
}

function normalizePositiveInt(value: unknown, label: string): number {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new ValidationError(`${label} must be a positive integer`);
  }
  return num;
}

function normalizeMoney(value: unknown, label: string, decimals = 2): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new ValidationError(`${label} must be a non-negative number`);
  }
  return Number(num.toFixed(decimals));
}

/**
 * Expected cost per received unit. Pack-priced lines store unit_cost rounded to cents
 * (10.00 / 3 → 3.33), so derive it from line_total / ordered_qty when available to avoid
 * phantom cent variances on correct invoices.
 */
function expectedUnitCostForPoItem(poItem: { unit_cost: string | null; line_total: string | null; ordered_qty: number }): number {
  const lineTotal = Number(poItem.line_total);
  const orderedQty = Number(poItem.ordered_qty);
  if (Number.isFinite(lineTotal) && lineTotal > 0 && orderedQty > 0) {
    return lineTotal / orderedQty;
  }
  return Number(poItem.unit_cost || 0);
}

export function allocateInvoiceLineAcceptedQty(input: {
  billedQty: number;
  poAcceptedQty: number;
  priorAllocatedAcceptedQty: number;
}): number {
  const remainingAccepted = Math.max(0, Math.floor(input.poAcceptedQty) - Math.floor(input.priorAllocatedAcceptedQty));
  return Math.max(0, Math.min(Math.floor(input.billedQty), remainingAccepted));
}

export function computeInvoiceVarianceSummary(input: {
  billedLines: Array<{ billed_qty: number; billed_unit_price: number }>;
  acceptedLines: Array<{ accepted_qty: number; expected_unit_cost: number }>;
}) {
  const billedTotal = Number(
    input.billedLines
      .reduce((sum, l) => sum + Number((l.billed_qty * l.billed_unit_price).toFixed(2)), 0)
      .toFixed(2),
  );
  const acceptedValue = Number(
    input.acceptedLines
      .reduce((sum, l) => sum + Number((l.accepted_qty * l.expected_unit_cost).toFixed(2)), 0)
      .toFixed(2),
  );
  const varianceAmount = Number((billedTotal - acceptedValue).toFixed(2));
  const status: "matched" | "pending_review" =
    Math.abs(varianceAmount) < 0.005 ? "matched" : "pending_review";
  return { billedTotal, acceptedValue, varianceAmount, status };
}

async function resolveActorStaffIdWithTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  actor: InvoiceActor,
) {
  if (actor.staffId) {
    const [row] = await tx.select({ id: staff.id, role: staff.role }).from(staff).where(eq(staff.id, actor.staffId)).limit(1);
    if (row) return row;
  }
  if (actor.id) {
    const [row] = await tx.select({ id: staff.id, role: staff.role }).from(staff).where(eq(staff.user_id, actor.id)).limit(1);
    if (row) return row;
  }
  throw new ValidationError(API_MESSAGES.poStaffCreatorRequired);
}

/**
 * Ensures a purchase order is in an invoiceable state and rejects cross-currency
 * invoices whose currency diverges from the purchase order currency.
 */
export function assertInvoiceEligibleForPurchaseOrder(
  order: { status: string; currency?: string | null },
  requestedCurrency?: string | null,
): string {
  if (order.status === "draft" || order.status === "cancelled") {
    throw new ConflictError(API_MESSAGES.supplierInvoicePoInvalidStatus);
  }
  const poCurrency = (cleanText(order.currency) || "MZN").toUpperCase().slice(0, 8);
  const explicitCurrency = cleanText(requestedCurrency)?.toUpperCase().slice(0, 8) || null;
  if (explicitCurrency && explicitCurrency !== poCurrency) {
    throw new ValidationError(API_MESSAGES.supplierInvoiceCurrencyMismatch);
  }
  return poCurrency;
}

/**
 * Records a supplier invoice against a purchase order and reconciles billed vs accepted value.
 */
export async function recordSupplierInvoice(
  input: CreateSupplierInvoiceInput,
  actor: InvoiceActor,
) {
  const invoiceNumber = cleanText(input.invoice_number);
  const purchaseOrderId = cleanText(input.purchase_order_id);
  if (!invoiceNumber || !purchaseOrderId) {
    throw new ValidationError(API_MESSAGES.supplierInvoiceNumberRequired);
  }
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new ValidationError(API_MESSAGES.supplierInvoiceItemsRequired);
  }

  const normalizedLines = input.items.map((line, index) => ({
    purchase_order_item_id: String(line.purchase_order_item_id || "").trim(),
    billed_qty: normalizePositiveInt(line.billed_qty, `Line #${index + 1} billed_qty`),
    // Keep sub-cent precision so per-unit prices of pack-billed goods (10.00 / 3) total correctly.
    billed_unit_price: normalizeMoney(line.billed_unit_price, `Line #${index + 1} billed_unit_price`, 4),
  }));
  if (normalizedLines.some((l) => !l.purchase_order_item_id)) {
    throw new ValidationError("purchase_order_item_id is required on each invoice item");
  }

  const idempotencyKey = cleanText(input.idempotency_key) || `inv-${randomUUID()}`;
  const [existingByKey] = await db
    .select()
    .from(supplierInvoices)
    .where(eq(supplierInvoices.idempotency_key, idempotencyKey))
    .limit(1);
  if (existingByKey) {
    if (
      existingByKey.purchase_order_id !== purchaseOrderId ||
      existingByKey.invoice_number !== invoiceNumber
    ) {
      throw new ConflictError("Idempotency key already used with another supplier invoice");
    }
    const [poScope] = await db
      .select({ store_id: posPurchaseOrders.store_id })
      .from(posPurchaseOrders)
      .where(eq(posPurchaseOrders.id, existingByKey.purchase_order_id))
      .limit(1);
    assertPoStoreScope(poScope?.store_id, actor.allowedStoreId);
    return { ...(await getSupplierInvoiceDetail(existingByKey.id, actor.allowedStoreId ?? null)), deduplicated: true };
  }

  const invoiceId = await db.transaction(async (tx) => {
    const staffRow = await resolveActorStaffIdWithTx(tx, actor);

    const [order] = await tx
      .select()
      .from(posPurchaseOrders)
      .where(eq(posPurchaseOrders.id, purchaseOrderId))
      .for("update")
      .limit(1);
    if (!order) {
      throw new NotFoundError(API_MESSAGES.poNotFound);
    }
    assertPoStoreScope(order.store_id, actor.allowedStoreId);
    const currency = assertInvoiceEligibleForPurchaseOrder(order, input.currency);

    const supplierId = cleanText(input.supplier_id) || order.supplier_id;
    if (!supplierId || (order.supplier_id && order.supplier_id !== supplierId)) {
      throw new ValidationError("Supplier does not match this purchase order");
    }

    const [dupNumber] = await tx
      .select({ id: supplierInvoices.id })
      .from(supplierInvoices)
      .where(
        and(
          eq(supplierInvoices.supplier_id, supplierId),
          eq(supplierInvoices.invoice_number, invoiceNumber),
        ),
      )
      .limit(1);
    if (dupNumber) {
      throw new ConflictError(API_MESSAGES.supplierInvoiceDuplicate);
    }

    const poItems = await tx
      .select()
      .from(posPurchaseOrderItems)
      .where(eq(posPurchaseOrderItems.purchase_order_id, order.id));
    const poItemMap = new Map(poItems.map((item) => [item.id, item]));

    const priorInvoiceItems = await tx
      .select({
        purchase_order_item_id: supplierInvoiceItems.purchase_order_item_id,
        accepted_qty: supplierInvoiceItems.accepted_qty,
        rejected_qty: supplierInvoiceItems.rejected_qty,
      })
      .from(supplierInvoiceItems)
      .innerJoin(supplierInvoices, eq(supplierInvoiceItems.invoice_id, supplierInvoices.id))
      .where(eq(supplierInvoices.purchase_order_id, order.id));

    const allocatedAcceptedByPoItem = new Map<string, number>();
    const allocatedRejectedByPoItem = new Map<string, number>();
    for (const prev of priorInvoiceItems) {
      allocatedAcceptedByPoItem.set(
        prev.purchase_order_item_id,
        (allocatedAcceptedByPoItem.get(prev.purchase_order_item_id) ?? 0) + Number(prev.accepted_qty || 0),
      );
      allocatedRejectedByPoItem.set(
        prev.purchase_order_item_id,
        (allocatedRejectedByPoItem.get(prev.purchase_order_item_id) ?? 0) + Number(prev.rejected_qty || 0),
      );
    }

    // Inspect damaged / rejected receipt items for variance attribution
    const receiptItems = await tx
      .select({
        receipt_id: posPurchaseReceiptItems.receipt_id,
        receipt_number: posPurchaseReceipts.receipt_number,
        purchase_order_item_id: posPurchaseReceiptItems.purchase_order_item_id,
        rejected_qty: posPurchaseReceiptItems.rejected_qty,
        rejection_reason: posPurchaseReceiptItems.rejection_reason,
      })
      .from(posPurchaseReceiptItems)
      .innerJoin(posPurchaseReceipts, eq(posPurchaseReceiptItems.receipt_id, posPurchaseReceipts.id))
      .where(eq(posPurchaseReceipts.purchase_order_id, order.id));

    const damagedByPoItem = new Map<string, { receipt_id: string; receipt_number: string; reason: string | null }>();
    for (const rItem of receiptItems) {
      if (Number(rItem.rejected_qty || 0) > 0 && !damagedByPoItem.has(rItem.purchase_order_item_id)) {
        damagedByPoItem.set(rItem.purchase_order_item_id, {
          receipt_id: rItem.receipt_id,
          receipt_number: rItem.receipt_number,
          reason: rItem.rejection_reason,
        });
      }
    }

    let billedTotal = 0;
    let acceptedTotalValue = 0;
    const newInvoiceId = randomUUID();
    const itemRows: Array<typeof supplierInvoiceItems.$inferInsert> = [];

    for (const line of normalizedLines) {
      const poItem = poItemMap.get(line.purchase_order_item_id);
      if (!poItem) {
        throw new ValidationError("Invoice item does not belong to target purchase order");
      }

      const billedLineTotal = Number((line.billed_qty * line.billed_unit_price).toFixed(2));
      const poAcceptedTotal = Number(poItem.received_qty || 0);
      const poRejectedTotal = Number(poItem.rejected_qty || 0);
      const priorAccepted = allocatedAcceptedByPoItem.get(poItem.id) ?? 0;
      const allocatedAccepted = allocateInvoiceLineAcceptedQty({
        billedQty: line.billed_qty,
        poAcceptedQty: poAcceptedTotal,
        priorAllocatedAcceptedQty: priorAccepted,
      });
      allocatedAcceptedByPoItem.set(poItem.id, priorAccepted + allocatedAccepted);

      const priorRejected = allocatedRejectedByPoItem.get(poItem.id) ?? 0;
      const remainingRejected = Math.max(0, poRejectedTotal - priorRejected);

      const poUnitCost = expectedUnitCostForPoItem(poItem);
      const lineAcceptedValue = Number((allocatedAccepted * poUnitCost).toFixed(2));
      const lineVariance = Number((billedLineTotal - lineAcceptedValue).toFixed(2));

      billedTotal += billedLineTotal;
      acceptedTotalValue += lineAcceptedValue;

      const damagedRef = damagedByPoItem.get(poItem.id);
      let reportedRejectedQty = 0;
      let varianceReason: string | null = null;
      if (Math.abs(lineVariance) >= 0.005) {
        if (remainingRejected > 0 && line.billed_qty > allocatedAccepted) {
          reportedRejectedQty = Math.min(remainingRejected, line.billed_qty - allocatedAccepted);
          allocatedRejectedByPoItem.set(poItem.id, priorRejected + reportedRejectedQty);
          varianceReason = `Damaged/rejected ${reportedRejectedQty} unit(s)${damagedRef?.reason ? `: ${damagedRef.reason}` : ""}`;
        } else if (line.billed_qty !== allocatedAccepted) {
          varianceReason = `Billed ${line.billed_qty} vs allocated accepted ${allocatedAccepted} (PO received ${poAcceptedTotal})`;
        } else {
          varianceReason = `Unit price billed ${line.billed_unit_price.toFixed(2)} vs PO cost ${poUnitCost.toFixed(2)}`;
        }
      }

      itemRows.push({
        id: randomUUID(),
        invoice_id: newInvoiceId,
        purchase_order_item_id: poItem.id,
        receipt_id: reportedRejectedQty > 0 ? (damagedRef?.receipt_id ?? null) : null,
        product_id: poItem.product_id,
        variant_id: poItem.variant_id,
        billed_qty: line.billed_qty,
        billed_unit_price: line.billed_unit_price.toFixed(2),
        billed_line_total: billedLineTotal.toFixed(2),
        accepted_qty: allocatedAccepted,
        rejected_qty: reportedRejectedQty,
        accepted_value: lineAcceptedValue.toFixed(2),
        variance_amount: lineVariance.toFixed(2),
        variance_reason: varianceReason,
      });
    }

    const finalBilledTotal = Number(billedTotal.toFixed(2));
    const finalAcceptedValue = Number(acceptedTotalValue.toFixed(2));
    const finalVariance = Number((finalBilledTotal - finalAcceptedValue).toFixed(2));
    const status: "matched" | "pending_review" =
      Math.abs(finalVariance) < 0.005 ? "matched" : "pending_review";
    const now = new Date();
    const parsedInvoiceDate = parseInvoiceDateInput(input.invoice_date, now);

    await tx.insert(supplierInvoices).values({
      id: newInvoiceId,
      supplier_id: supplierId,
      purchase_order_id: order.id,
      invoice_number: invoiceNumber,
      currency,
      invoice_date: parsedInvoiceDate,
      billed_total: finalBilledTotal.toFixed(2),
      accepted_value: finalAcceptedValue.toFixed(2),
      variance_amount: finalVariance.toFixed(2),
      status,
      notes: cleanText(input.notes),
      idempotency_key: idempotencyKey,
      created_by: staffRow.id,
      created_at: now,
      updated_at: now,
    });

    await tx.insert(supplierInvoiceItems).values(itemRows);

    if (status === "pending_review") {
      const totalRejected = itemRows.reduce((sum, r) => sum + Number(r.rejected_qty || 0), 0);
      await upsertOpenAdminTask(tx, {
        task_type: "receipt_variance",
        source_type: "supplier_invoice",
        source_id: newInvoiceId,
        store_id: order.store_id ?? null,
        warehouse_id: order.location_id,
        priority: "high",
        title: TIMELINE_MESSAGES.invoiceVarianceTaskTitle(
          invoiceNumber,
          finalVariance.toFixed(2),
          currency,
          order.number,
        ),
        details: {
          invoice_id: newInvoiceId,
          invoice_number: invoiceNumber,
          purchase_order_id: order.id,
          po_number: order.number,
          supplier_id: supplierId,
          billed_total: finalBilledTotal,
          accepted_value: finalAcceptedValue,
          variance_amount: finalVariance,
          damaged_qty: totalRejected,
          link: `/admin/suppliers/${supplierId}`,
        },
      });
    }

    await logAction(
      {
        userId: staffRow.id,
        action: "supplier_invoice.create",
        entityType: "supplier",
        entityId: supplierId,
        details: {
          invoice_id: newInvoiceId,
          invoice_number: invoiceNumber,
          purchase_order_id: order.id,
          po_number: order.number,
          billed_total: finalBilledTotal,
          accepted_value: finalAcceptedValue,
          variance_amount: finalVariance,
          status,
        },
      },
      tx,
    );

    return newInvoiceId;
  });

  return { ...(await getSupplierInvoiceDetail(invoiceId, actor.allowedStoreId ?? null)), deduplicated: false };
}

export async function resolveSupplierInvoiceVariance(
  invoiceId: string,
  input: {
    resolution_note: string;
    supervisor_approval_token?: string | null;
  },
  actor: InvoiceActor,
) {
  const note = cleanText(input.resolution_note);
  if (!note) {
    throw new ValidationError(API_MESSAGES.supplierInvoiceResolveNoteRequired);
  }

  await db.transaction(async (tx) => {
    const staffRow = await resolveActorStaffIdWithTx(tx, actor);

    const [invoice] = await tx
      .select()
      .from(supplierInvoices)
      .where(eq(supplierInvoices.id, invoiceId))
      .for("update")
      .limit(1);
    if (!invoice) {
      throw new NotFoundError(API_MESSAGES.supplierInvoiceNotFound);
    }

    const [poRow] = await tx
      .select({ store_id: posPurchaseOrders.store_id, location_id: posPurchaseOrders.location_id })
      .from(posPurchaseOrders)
      .where(eq(posPurchaseOrders.id, invoice.purchase_order_id))
      .limit(1);
    assertPoStoreScope(poRow?.store_id, actor.allowedStoreId);
    if (invoice.status !== "pending_review") {
      throw new ConflictError("Only invoices pending review can have their variance resolved");
    }

    // Require admin/supervisor authority or valid single-use approval token
    if (staffRow.role !== "admin" && staffRow.role !== "manager") {
      if (!input.supervisor_approval_token) {
        throw new ForbiddenError(API_MESSAGES.supplierInvoiceResolveSupervisorOnly);
      }
      try {
        await consumeApprovalToken(
          input.supervisor_approval_token,
          "supplier_invoice_resolve_variance",
          hashPosRequest({ invoice_id: invoiceId }),
          poRow?.store_id ?? poRow?.location_id ?? "web-admin",
          tx as never,
        );
      } catch (err) {
        if (err instanceof PosApprovalError) {
          throw new ForbiddenError(err.message);
        }
        throw err;
      }
    }

    const now = new Date();
    await tx
      .update(supplierInvoices)
      .set({
        status: "resolved",
        resolution_note: note,
        resolved_by: staffRow.id,
        resolved_at: now,
        updated_at: now,
      })
      .where(eq(supplierInvoices.id, invoiceId));

    // Close linked open variance task(s)
    await tx
      .update(adminTasks)
      .set({
        status: "resolved",
        resolved_by: staffRow.id,
        resolved_at: now,
        resolution_note: note,
        updated_at: now,
      })
      .where(
        and(
          eq(adminTasks.source_type, "supplier_invoice"),
          eq(adminTasks.source_id, invoiceId),
        ),
      );

    await logAction(
      {
        userId: staffRow.id,
        action: "supplier_invoice.resolve_variance",
        entityType: "supplier",
        entityId: invoice.supplier_id,
        details: {
          invoice_id: invoiceId,
          invoice_number: invoice.invoice_number,
          purchase_order_id: invoice.purchase_order_id,
          variance_amount: Number(invoice.variance_amount),
          resolution_note: note,
        },
      },
      tx,
    );
  });

  return getSupplierInvoiceDetail(invoiceId, actor.allowedStoreId ?? null);
}

function parseRangeDate(raw: string | undefined, endOfDay: boolean): Date | null {
  const clean = cleanText(raw);
  if (!clean) return null;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(clean)
    ? `${clean}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`
    : clean;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    throw new ValidationError("Invalid date filter");
  }
  return d;
}

export async function listSupplierInvoices(filters: {
  invoiceId?: string;
  supplierId?: string;
  purchaseOrderId?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  allowedStoreId?: string | null;
  offset?: number;
  limit?: number;
} = {}) {
  const { IS_DEMO_MODE } = await import("@/config/constants");
  if (IS_DEMO_MODE) return [];
  const conditions = [];
  if (filters.invoiceId) conditions.push(eq(supplierInvoices.id, filters.invoiceId));
  if (filters.supplierId) conditions.push(eq(supplierInvoices.supplier_id, filters.supplierId));
  if (filters.purchaseOrderId) conditions.push(eq(supplierInvoices.purchase_order_id, filters.purchaseOrderId));
  if (filters.status && filters.status !== "all") conditions.push(eq(supplierInvoices.status, filters.status));
  const fromDate = parseRangeDate(filters.dateFrom, false);
  const toDate = parseRangeDate(filters.dateTo, true);
  if (fromDate) conditions.push(gte(supplierInvoices.invoice_date, fromDate));
  if (toDate) conditions.push(lte(supplierInvoices.invoice_date, toDate));
  if (filters.allowedStoreId) conditions.push(eq(posPurchaseOrders.store_id, filters.allowedStoreId));

  const baseQuery = db
    .select({
      invoice: supplierInvoices,
      supplier_name: suppliers.name,
      supplier_code: suppliers.code,
      po_number: posPurchaseOrders.number,
      po_status: posPurchaseOrders.status,
      po_store_id: posPurchaseOrders.store_id,
    })
    .from(supplierInvoices)
    .leftJoin(suppliers, eq(supplierInvoices.supplier_id, suppliers.id))
    .leftJoin(posPurchaseOrders, eq(supplierInvoices.purchase_order_id, posPurchaseOrders.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(supplierInvoices.created_at), supplierInvoices.id);

  const hasLimit = typeof filters.limit === "number" && Number.isFinite(filters.limit) && filters.limit > 0;
  const invoices = hasLimit
    ? await baseQuery.limit(Math.trunc(filters.limit!)).offset(Math.max(0, Math.trunc(filters.offset ?? 0)))
    : await baseQuery;

  const invoiceIds = invoices.map((r) => r.invoice.id);
  const poIds = Array.from(new Set(invoices.map((r) => r.invoice.purchase_order_id)));

  const itemsByInvoice = new Map<string, Array<Record<string, unknown>>>();
  const damagedReceiptsByPo = new Map<string, Array<{ receipt_id: string; receipt_number: string; rejected_qty: number; rejection_reason: string | null }>>();

  if (invoiceIds.length > 0) {
    const itemRows = await db
      .select({
        item: supplierInvoiceItems,
        product_title: products.title,
        variant_title: productVariants.title,
        variant_sku: productVariants.sku,
      })
      .from(supplierInvoiceItems)
      .leftJoin(products, eq(supplierInvoiceItems.product_id, products.id))
      .leftJoin(productVariants, eq(supplierInvoiceItems.variant_id, productVariants.id))
      .where(inArray(supplierInvoiceItems.invoice_id, invoiceIds));

    for (const row of itemRows) {
      const list = itemsByInvoice.get(row.item.invoice_id) ?? [];
      list.push({
        ...row.item,
        product_title: row.product_title,
        variant_title: row.variant_title,
        variant_sku: row.variant_sku,
      });
      itemsByInvoice.set(row.item.invoice_id, list);
    }
  }

  if (poIds.length > 0) {
    const receiptDamaged = await db
      .select({
        purchase_order_id: posPurchaseReceipts.purchase_order_id,
        receipt_id: posPurchaseReceipts.id,
        receipt_number: posPurchaseReceipts.receipt_number,
        rejected_qty: posPurchaseReceiptItems.rejected_qty,
        rejection_reason: posPurchaseReceiptItems.rejection_reason,
      })
      .from(posPurchaseReceiptItems)
      .innerJoin(posPurchaseReceipts, eq(posPurchaseReceiptItems.receipt_id, posPurchaseReceipts.id))
      .where(inArray(posPurchaseReceipts.purchase_order_id, poIds));

    for (const row of receiptDamaged) {
      if (Number(row.rejected_qty || 0) <= 0) continue;
      const list = damagedReceiptsByPo.get(row.purchase_order_id) ?? [];
      list.push({
        receipt_id: row.receipt_id,
        receipt_number: row.receipt_number,
        rejected_qty: Number(row.rejected_qty),
        rejection_reason: row.rejection_reason,
      });
      damagedReceiptsByPo.set(row.purchase_order_id, list);
    }
  }

  return invoices.map((row) => {
    const items = itemsByInvoice.get(row.invoice.id) ?? [];
    const damagedBatches = damagedReceiptsByPo.get(row.invoice.purchase_order_id) ?? [];
    const damagedQty = items.reduce((sum, item) => sum + Number(item.rejected_qty || 0), 0);
    return {
      ...row.invoice,
      supplier_name: row.supplier_name ?? null,
      supplier_code: row.supplier_code ?? null,
      po_number: row.po_number ?? null,
      po_status: row.po_status ?? null,
      po_store_id: row.po_store_id ?? null,
      damaged_qty: damagedQty,
      damaged_receipts: damagedBatches,
      items,
    };
  });
}

interface CurrencyReconciliationSummary {
  currency: string;
  total_ordered_value: string;
  total_po_accepted_value: string;
  total_billed_value: string;
  total_invoiced_accepted_value: string;
  pending_variance_amount: string;
  resolved_variance_amount: string;
  total_damaged_qty: number;
  invoice_count: number;
  pending_review_count: number;
}

export function groupReconciliationByCurrency(input: {
  poItems: Array<{
    currency?: string | null;
    ordered_qty?: number | null;
    received_qty?: number | null;
    rejected_qty?: number | null;
    unit_cost?: string | number | null;
  }>;
  invoices: Array<{
    currency?: string | null;
    billed_total?: string | number | null;
    accepted_value?: string | number | null;
    variance_amount?: string | number | null;
    status?: string | null;
  }>;
}): CurrencyReconciliationSummary[] {
  const map = new Map<
    string,
    {
      ordered: number;
      poAccepted: number;
      billed: number;
      invoicedAccepted: number;
      pendingVariance: number;
      resolvedVariance: number;
      damagedQty: number;
      invoiceCount: number;
      pendingReviewCount: number;
    }
  >();

  const ensure = (curRaw: string | null | undefined) => {
    const code = String(curRaw || "MZN").trim().toUpperCase() || "MZN";
    let entry = map.get(code);
    if (!entry) {
      entry = {
        ordered: 0,
        poAccepted: 0,
        billed: 0,
        invoicedAccepted: 0,
        pendingVariance: 0,
        resolvedVariance: 0,
        damagedQty: 0,
        invoiceCount: 0,
        pendingReviewCount: 0,
      };
      map.set(code, entry);
    }
    return entry;
  };

  for (const item of input.poItems) {
    const bucket = ensure(item.currency);
    const unitCost = Number(item.unit_cost || 0);
    bucket.ordered += Number(item.ordered_qty || 0) * unitCost;
    bucket.poAccepted += Number(item.received_qty || 0) * unitCost;
    bucket.damagedQty += Number(item.rejected_qty || 0);
  }

  for (const inv of input.invoices) {
    const bucket = ensure(inv.currency);
    bucket.billed += Number(inv.billed_total || 0);
    bucket.invoicedAccepted += Number(inv.accepted_value || 0);
    bucket.invoiceCount += 1;
    const variance = Number(inv.variance_amount || 0);
    if (inv.status === "pending_review") {
      bucket.pendingVariance += variance;
      bucket.pendingReviewCount += 1;
    } else if (inv.status === "resolved") {
      bucket.resolvedVariance += variance;
    }
  }

  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, b]) => ({
      currency,
      total_ordered_value: b.ordered.toFixed(2),
      total_po_accepted_value: b.poAccepted.toFixed(2),
      total_billed_value: b.billed.toFixed(2),
      total_invoiced_accepted_value: b.invoicedAccepted.toFixed(2),
      pending_variance_amount: b.pendingVariance.toFixed(2),
      resolved_variance_amount: b.resolvedVariance.toFixed(2),
      total_damaged_qty: b.damagedQty,
      invoice_count: b.invoiceCount,
      pending_review_count: b.pendingReviewCount,
    }));
}

export async function getSupplierInvoiceDetail(
  invoiceId: string,
  allowedStoreId: string | null = null,
) {
  const list = await listSupplierInvoices({ invoiceId });
  const found = list.find((item) => item.id === invoiceId);
  if (!found) {
    throw new NotFoundError(API_MESSAGES.supplierInvoiceNotFound);
  }
  assertPoStoreScope(found.po_store_id, allowedStoreId);
  return found;
}

export async function getSupplierReconciliationReport(
  supplierId: string,
  filters: {
    status?: string;
    dateFrom?: string;
    dateTo?: string;
    allowedStoreId?: string | null;
  } = {},
) {
  const [supplierRow] = await db
    .select()
    .from(suppliers)
    .where(eq(suppliers.id, supplierId))
    .limit(1);
  if (!supplierRow) {
    throw new NotFoundError(API_MESSAGES.supplierNotFound);
  }

  const fromDate = parseRangeDate(filters.dateFrom, false);
  const toDate = parseRangeDate(filters.dateTo, true);

  const invoices = await listSupplierInvoices({
    supplierId,
    status: filters.status,
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
    allowedStoreId: filters.allowedStoreId,
  });

  const poConditions = [eq(posPurchaseOrders.supplier_id, supplierId)];
  if (filters.allowedStoreId) {
    poConditions.push(eq(posPurchaseOrders.store_id, filters.allowedStoreId));
  }
  if (fromDate) {
    poConditions.push(sql`COALESCE(${posPurchaseOrders.confirmed_at}, ${posPurchaseOrders.created_at}) >= ${fromDate}`);
  }
  if (toDate) {
    poConditions.push(sql`COALESCE(${posPurchaseOrders.confirmed_at}, ${posPurchaseOrders.created_at}) <= ${toDate}`);
  }

  const poItems = await db
    .select({
      po_id: posPurchaseOrders.id,
      po_number: posPurchaseOrders.number,
      po_status: posPurchaseOrders.status,
      currency: sql<string>`COALESCE(NULLIF(${posPurchaseOrderItems.currency}, ''), NULLIF(${posPurchaseOrders.currency}, ''), 'MZN')`,
      ordered_qty: posPurchaseOrderItems.ordered_qty,
      received_qty: posPurchaseOrderItems.received_qty,
      rejected_qty: posPurchaseOrderItems.rejected_qty,
      unit_cost: posPurchaseOrderItems.unit_cost,
    })
    .from(posPurchaseOrderItems)
    .innerJoin(posPurchaseOrders, eq(posPurchaseOrderItems.purchase_order_id, posPurchaseOrders.id))
    .where(and(...poConditions));

  const currencySummaries = groupReconciliationByCurrency({ poItems, invoices });
  const totalDamagedQty = currencySummaries.reduce((s, g) => s + g.total_damaged_qty, 0);
  const totalPendingReviewCount = currencySummaries.reduce((s, g) => s + g.pending_review_count, 0);
  const single = currencySummaries.length <= 1 ? (currencySummaries[0] ?? null) : null;
  const hasMultipleCurrencies = currencySummaries.length > 1;

  return {
    supplier: supplierRow,
    has_multiple_currencies: hasMultipleCurrencies,
    currencies: currencySummaries.map((c) => c.currency),
    currency_summaries: currencySummaries,
    summary: {
      currency: hasMultipleCurrencies ? "MULTI" : (single?.currency ?? "MZN"),
      mixed_currency: hasMultipleCurrencies,
      total_ordered_value: hasMultipleCurrencies ? null : (single?.total_ordered_value ?? "0.00"),
      total_po_accepted_value: hasMultipleCurrencies ? null : (single?.total_po_accepted_value ?? "0.00"),
      total_billed_value: hasMultipleCurrencies ? null : (single?.total_billed_value ?? "0.00"),
      total_invoiced_accepted_value: hasMultipleCurrencies ? null : (single?.total_invoiced_accepted_value ?? "0.00"),
      pending_variance_amount: hasMultipleCurrencies ? null : (single?.pending_variance_amount ?? "0.00"),
      resolved_variance_amount: hasMultipleCurrencies ? null : (single?.resolved_variance_amount ?? "0.00"),
      total_damaged_qty: totalDamagedQty,
      invoice_count: invoices.length,
      pending_review_count: totalPendingReviewCount,
    },
    invoices,
  };
}

export const RECONCILIATION_CSV_HEADERS = [
  "Invoice_Number",
  "PO_Number",
  "Supplier",
  "Status",
  "Billed_Total",
  "Accepted_Value",
  "Variance_Amount",
  "Damaged_Qty",
  "Damaged_Receipts",
  "Currency",
  "Resolution_Note",
  "Created_At",
  "Invoice_Date",
];

export async function getSupplierReconciliationCsvRows(filters: {
  supplierId?: string;
  purchaseOrderId?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  allowedStoreId?: string | null;
  offset?: number;
  limit?: number;
}) {
  const rows = await listSupplierInvoices(filters);
  return rows.map((inv) => [
    inv.invoice_number,
    inv.po_number || inv.purchase_order_id,
    inv.supplier_name || inv.supplier_id,
    inv.status,
    Number(inv.billed_total).toFixed(2),
    Number(inv.accepted_value).toFixed(2),
    Number(inv.variance_amount).toFixed(2),
    inv.damaged_qty,
    inv.damaged_receipts.map((d) => `${d.receipt_number}(-${d.rejected_qty})`).join("; "),
    inv.currency,
    inv.resolution_note || "",
    inv.created_at instanceof Date ? inv.created_at.toISOString() : String(inv.created_at || ""),
    inv.invoice_date instanceof Date ? inv.invoice_date.toISOString() : String(inv.invoice_date || ""),
  ]);
}
