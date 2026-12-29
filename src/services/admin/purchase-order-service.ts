import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, like, lte, ne, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { API_MESSAGES } from "@/lib/api-messages";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { logAction } from "@/services/admin/audit-service";
import { listPurchaseOrderReceipts } from "@/services/admin/purchase-receipt-service";
import type { DbTx } from "@/services/orders/order-pricing-service";
import {
  auditLogs,
  inventory,
  posPurchaseOrderItems,
  posPurchaseOrders,
  products,
  productVariants,
  staff,
  stores,
  supplierProducts,
  suppliers,
  warehouses,
} from "@/storage/database/shared/schema";

interface PurchaseOrderActor {
  id?: string | null;
  staffId?: string | null;
  allowedStoreId?: string | null;
}

function assertOrderStoreScope(
  orderStoreId: string | null | undefined,
  allowedStoreId?: string | null,
) {
  if (allowedStoreId && orderStoreId !== allowedStoreId) {
    throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
  }
}

export interface PurchaseOrderLineInput {
  product_id: string;
  variant_id?: string | null;
  supplier_product_id?: string | null;
  supplier_sku?: string | null;
  purchase_unit?: string | null;
  pack_size?: number | string | null;
  purchase_qty?: number | string | null;
  ordered_qty?: number | string | null;
  pack_price?: number | string | null;
  unit_cost?: number | string | null;
  currency?: string | null;
}

interface CreateWebPurchaseOrderInput {
  supplier_id: string;
  location_id: string;
  store_id?: string | null;
  status?: "draft" | "ordered";
  expected_arrival_at?: string | Date | null;
  payment_terms?: string | null;
  currency?: string | null;
  notes?: string | null;
  idempotency_key?: string | null;
  items: PurchaseOrderLineInput[];
}

interface UpdateDraftPurchaseOrderInput {
  supplier_id?: string;
  location_id?: string;
  store_id?: string | null;
  expected_arrival_at?: string | Date | null;
  payment_terms?: string | null;
  currency?: string | null;
  notes?: string | null;
  items?: PurchaseOrderLineInput[];
}

const ACTIVE_IN_TRANSIT_STATUSES = new Set(["ordered", "partially_received"]);

function cleanText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  return trimmed || null;
}

function parseOptionalDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new ValidationError("Invalid expected_arrival_at date");
  }
  return d;
}

function generatePoNumber(): string {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const suffix = randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase();
  return `PO-${ymd}-${suffix}`;
}

async function resolveStaffIdWithTx(tx: DbTx, actor: PurchaseOrderActor): Promise<string> {
  if (actor.staffId) {
    const [row] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.id, actor.staffId)).limit(1);
    if (row) return row.id;
  }
  if (actor.id) {
    const [row] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.user_id, actor.id)).limit(1);
    if (row) return row.id;
  }
  throw new ValidationError(API_MESSAGES.poStaffCreatorRequired);
}

function normalizePoCurrencyCode(raw: unknown, fallback = "MZN"): string {
  const cleaned = cleanText(raw);
  return (cleaned || fallback).toUpperCase().slice(0, 8);
}

/**
 * Validates that a supplier SKU quote is active, already effective at ordering time,
 * and matches the purchase order's single currency.
 */
export function assertQuoteEligibleForImmediateOrder(
  quote: {
    is_active: boolean;
    effective_from: Date | string;
    currency?: string | null;
  },
  orderCurrency: string,
  explicitLineCurrency?: string | null,
  now: Date = new Date(),
): string {
  if (!quote.is_active) {
    throw new ValidationError(API_MESSAGES.poQuoteInactive);
  }
  const effectiveMs = new Date(quote.effective_from).getTime();
  if (Number.isFinite(effectiveMs) && effectiveMs > now.getTime()) {
    throw new ValidationError(API_MESSAGES.poQuoteNotEffective);
  }
  const quoteCurrency = normalizePoCurrencyCode(quote.currency, "MZN");
  const poCurrency = normalizePoCurrencyCode(orderCurrency, "MZN");
  if (quoteCurrency !== poCurrency) {
    throw new ValidationError(API_MESSAGES.poCurrencyMismatch);
  }
  if (explicitLineCurrency && explicitLineCurrency.trim()) {
    const requested = normalizePoCurrencyCode(explicitLineCurrency, quoteCurrency);
    if (requested !== quoteCurrency) {
      throw new ValidationError(API_MESSAGES.poCurrencyMismatch);
    }
  }
  return quoteCurrency;
}

async function resolveLocationAndStoreWithTx(
  tx: DbTx,
  locationId: string,
  explicitStoreId?: string | null,
) {
  const cleanLocationId = cleanText(locationId);
  if (!cleanLocationId) {
    throw new ValidationError(API_MESSAGES.inventoryLocationRequired);
  }
  const [wh] = await tx
    .select({ id: warehouses.id, name: warehouses.name })
    .from(warehouses)
    .where(and(eq(warehouses.id, cleanLocationId), eq(warehouses.is_active, true), ne(warehouses.type, "supplier")))
    .limit(1);
  if (!wh) {
    throw new ValidationError(API_MESSAGES.inventoryLocationNotFound);
  }

  const owningStores = await tx
    .select({ id: stores.id })
    .from(stores)
    .where(and(eq(stores.warehouse_id, wh.id), eq(stores.status, "active")));

  let resolvedStoreId: string | null = null;
  if (cleanText(explicitStoreId)) {
    const requestedStoreId = cleanText(explicitStoreId)!;
    const [st] = await tx
      .select({ id: stores.id })
      .from(stores)
      .where(and(eq(stores.id, requestedStoreId), eq(stores.status, "active")))
      .limit(1);
    if (!st) throw new ValidationError(API_MESSAGES.inventoryLocationNotFound);
    if (owningStores.length > 0 && !owningStores.some((s) => s.id === st.id)) {
      throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
    }
    resolvedStoreId = st.id;
  } else {
    resolvedStoreId = owningStores[0]?.id ?? null;
  }

  return { warehouse: wh, storeId: resolvedStoreId };
}

async function buildSnapshotLineItemsWithTx(
  tx: DbTx,
  supplierId: string,
  orderCurrency: string,
  rawItems: PurchaseOrderLineInput[],
) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new ValidationError(API_MESSAGES.poItemsRequired);
  }

  const now = new Date();
  const normalizedPoCurrency = normalizePoCurrencyCode(orderCurrency, "MZN");
  const normalized: Array<typeof posPurchaseOrderItems.$inferInsert> = [];

  for (const item of rawItems) {
    const productId = cleanText(item.product_id);
    if (!productId) throw new ValidationError("product_id is required on each PO line");

    const [product] = await tx
      .select({ id: products.id, title: products.title, cost_price: products.cost_price })
      .from(products)
      .where(eq(products.id, productId))
      .limit(1);
    if (!product) throw new NotFoundError(API_MESSAGES.productNotFound);

    const variantId = cleanText(item.variant_id);
    let variantCost: string | null = null;
    if (variantId) {
      const [variant] = await tx
        .select({ id: productVariants.id, cost: productVariants.cost })
        .from(productVariants)
        .where(and(eq(productVariants.id, variantId), eq(productVariants.product_id, productId)))
        .limit(1);
      if (!variant) throw new ValidationError(API_MESSAGES.inventoryProductVariantMismatch);
      variantCost = variant.cost;
    } else {
      const [anyVar] = await tx
        .select({ id: productVariants.id })
        .from(productVariants)
        .where(eq(productVariants.product_id, productId))
        .limit(1);
      if (anyVar) throw new ValidationError(API_MESSAGES.inventoryVariantRequired);
    }

    const quoteId = cleanText(item.supplier_product_id);
    let quote: typeof supplierProducts.$inferSelect | null = null;
    if (quoteId) {
      const [q] = await tx
        .select()
        .from(supplierProducts)
        .where(and(eq(supplierProducts.id, quoteId), eq(supplierProducts.supplier_id, supplierId)))
        .limit(1);
      if (!q) throw new NotFoundError(API_MESSAGES.supplierSkuNotFound);
      quote = q;
    }

    const packSize = item.pack_size !== undefined && item.pack_size !== null && item.pack_size !== ""
      ? Number(item.pack_size)
      : (quote?.pack_size ?? 1);
    if (!Number.isInteger(packSize) || packSize <= 0) {
      throw new ValidationError(API_MESSAGES.supplierSkuInvalidPack);
    }

    let purchaseQty: number;
    let orderedQty: number;
    if (item.purchase_qty !== undefined && item.purchase_qty !== null && item.purchase_qty !== "") {
      purchaseQty = Number(item.purchase_qty);
      if (!Number.isInteger(purchaseQty) || purchaseQty <= 0) {
        throw new ValidationError("purchase_qty must be a positive integer");
      }
      orderedQty = purchaseQty * packSize;
      if (item.ordered_qty !== undefined && item.ordered_qty !== null && item.ordered_qty !== ""
        && Number(item.ordered_qty) !== orderedQty) {
        throw new ValidationError("ordered_qty must equal purchase_qty × pack_size");
      }
    } else if (item.ordered_qty !== undefined && item.ordered_qty !== null && item.ordered_qty !== "") {
      orderedQty = Number(item.ordered_qty);
      // Packs needed to cover the units; pricing below is per unit so the total matches ordered_qty.
      purchaseQty = Math.max(1, Math.ceil(orderedQty / packSize));
    } else {
      purchaseQty = quote?.moq ?? 1;
      orderedQty = purchaseQty * packSize;
    }

    if (!Number.isInteger(orderedQty) || orderedQty <= 0) {
      throw new ValidationError("ordered_qty must be a positive integer");
    }

    const explicitLineCurrency = cleanText(item.currency);
    let lineCurrency: string;
    if (quote) {
      lineCurrency = assertQuoteEligibleForImmediateOrder(
        quote,
        normalizedPoCurrency,
        explicitLineCurrency,
        now,
      );
    } else {
      if (
        explicitLineCurrency &&
        normalizePoCurrencyCode(explicitLineCurrency, normalizedPoCurrency) !== normalizedPoCurrency
      ) {
        throw new ValidationError(API_MESSAGES.poCurrencyMismatch);
      }
      lineCurrency = normalizedPoCurrency;
    }
    const purchaseUnit = cleanText(item.purchase_unit) || quote?.purchase_unit || "unit";
    const supplierSku = cleanText(item.supplier_sku) ?? quote?.supplier_sku ?? null;

    let packPriceNum: number | null = null;
    let unitCostNum: number;
    let lineTotalNum: number;

    const explicitUnitCost = item.unit_cost !== undefined && item.unit_cost !== null && item.unit_cost !== ""
      ? Number(item.unit_cost)
      : null;
    const explicitPackPrice = item.pack_price !== undefined && item.pack_price !== null && item.pack_price !== ""
      ? Number(item.pack_price)
      : null;

    if (explicitUnitCost !== null) {
      if (!Number.isFinite(explicitUnitCost) || explicitUnitCost < 0) {
        throw new ValidationError(API_MESSAGES.supplierSkuInvalidPrice);
      }
      unitCostNum = explicitUnitCost;
      packPriceNum = explicitPackPrice ?? unitCostNum * packSize;
      lineTotalNum = orderedQty * unitCostNum;
    } else if (explicitPackPrice !== null || quote) {
      const refPackPrice = explicitPackPrice ?? Number(quote!.unit_price);
      if (!Number.isFinite(refPackPrice) || refPackPrice < 0) {
        throw new ValidationError(API_MESSAGES.supplierSkuInvalidPrice);
      }
      packPriceNum = refPackPrice;
      unitCostNum = refPackPrice / packSize;
      // Bill exactly the units ordered (equals purchaseQty × packPrice when ordered_qty is a whole number of packs).
      lineTotalNum = orderedQty * refPackPrice / packSize;
    } else {
      const fallbackCost = Number(variantCost ?? product.cost_price ?? 0);
      unitCostNum = Number.isFinite(fallbackCost) && fallbackCost >= 0 ? fallbackCost : 0;
      packPriceNum = unitCostNum * packSize;
      lineTotalNum = orderedQty * unitCostNum;
    }

    normalized.push({
      id: randomUUID(),
      purchase_order_id: "", // filled by caller
      product_id: productId,
      variant_id: variantId,
      supplier_product_id: quote?.id ?? null,
      supplier_sku: supplierSku,
      purchase_unit: purchaseUnit,
      pack_size: packSize,
      purchase_qty: purchaseQty,
      pack_price: packPriceNum !== null ? packPriceNum.toFixed(2) : null,
      currency: lineCurrency,
      line_total: lineTotalNum.toFixed(2),
      ordered_qty: orderedQty,
      received_qty: 0,
      unit_cost: unitCostNum.toFixed(2),
    });
  }

  return normalized;
}

export async function createWebPurchaseOrder(
  input: CreateWebPurchaseOrderInput,
  actor: PurchaseOrderActor,
) {
  const idempotencyKey = cleanText(input.idempotency_key) || `web-po-${randomUUID()}`;
  const [existingByKey] = await db
    .select({ id: posPurchaseOrders.id })
    .from(posPurchaseOrders)
    .where(eq(posPurchaseOrders.idempotency_key, idempotencyKey))
    .limit(1);
  if (existingByKey) {
    const detail = await getAdminPurchaseOrderDetail(existingByKey.id, actor.allowedStoreId ?? null);
    return { ...detail, deduplicated: true };
  }

  const targetStatus = input.status === "ordered" ? "ordered" : "draft";
  const expectedArrival = parseOptionalDate(input.expected_arrival_at);
  const currency = (cleanText(input.currency) || "MZN").toUpperCase().slice(0, 8);

  const poId = await db.transaction(async (tx) => {
    const creatorStaffId = await resolveStaffIdWithTx(tx, actor);

    const [supplier] = await tx
      .select()
      .from(suppliers)
      .where(eq(suppliers.id, input.supplier_id))
      .limit(1);
    if (!supplier) throw new NotFoundError(API_MESSAGES.supplierNotFound);
    if (!supplier.is_active) throw new ValidationError(API_MESSAGES.supplierInactive);

    const { warehouse, storeId } = await resolveLocationAndStoreWithTx(tx, input.location_id, input.store_id);
    assertOrderStoreScope(storeId, actor.allowedStoreId);
    const items = await buildSnapshotLineItemsWithTx(tx, supplier.id, currency, input.items);

    const newPoId = randomUUID();
    const now = new Date();
    await tx.insert(posPurchaseOrders).values({
      id: newPoId,
      number: generatePoNumber(),
      supplier: supplier.name,
      supplier_id: supplier.id,
      store_id: storeId,
      location_id: warehouse.id,
      status: targetStatus,
      expected_arrival_at: expectedArrival,
      payment_terms: cleanText(input.payment_terms),
      currency,
      notes: cleanText(input.notes),
      created_by: creatorStaffId,
      confirmed_by: targetStatus === "ordered" ? creatorStaffId : null,
      confirmed_at: targetStatus === "ordered" ? now : null,
      received_by: null,
      idempotency_key: idempotencyKey,
      created_at: now,
      updated_at: now,
    });

    await tx.insert(posPurchaseOrderItems).values(
      items.map((item) => ({ ...item, purchase_order_id: newPoId })),
    );

    await logAction(
      {
        userId: creatorStaffId,
        action: targetStatus === "ordered" ? "purchase_order.confirm" : "purchase_order.create",
        entityType: "purchase_order",
        entityId: newPoId,
        details: {
          status: targetStatus,
          supplier_id: supplier.id,
          location_id: warehouse.id,
          item_count: items.length,
        },
      },
      tx,
    );

    return newPoId;
  });

  const detail = await getAdminPurchaseOrderDetail(poId, actor.allowedStoreId ?? null);
  return { ...detail, deduplicated: false };
}

export async function updateDraftPurchaseOrder(
  poId: string,
  input: UpdateDraftPurchaseOrderInput,
  actor: PurchaseOrderActor,
) {
  await db.transaction(async (tx) => {
    const actorStaffId = await resolveStaffIdWithTx(tx, actor);
    const [order] = await tx
      .select()
      .from(posPurchaseOrders)
      .where(eq(posPurchaseOrders.id, poId))
      .for("update")
      .limit(1);
    if (!order) throw new NotFoundError(API_MESSAGES.poNotFound);
    assertOrderStoreScope(order.store_id, actor.allowedStoreId);
    if (order.status !== "draft") throw new ConflictError(API_MESSAGES.poDraftOnly);

    let supplierId = order.supplier_id;
    let supplierName = order.supplier;
    if (input.supplier_id) {
      const [sup] = await tx.select().from(suppliers).where(eq(suppliers.id, input.supplier_id)).limit(1);
      if (!sup) throw new NotFoundError(API_MESSAGES.supplierNotFound);
      if (!sup.is_active) throw new ValidationError(API_MESSAGES.supplierInactive);
      supplierId = sup.id;
      supplierName = sup.name;
    }

    let locationId = order.location_id;
    let storeId = order.store_id;
    if (input.location_id) {
      const loc = await resolveLocationAndStoreWithTx(tx, input.location_id, input.store_id);
      assertOrderStoreScope(loc.storeId, actor.allowedStoreId);
      locationId = loc.warehouse.id;
      storeId = loc.storeId;
    }

    const nextCurrency = (cleanText(input.currency) || order.currency || "MZN").toUpperCase().slice(0, 8);
    const patch: Partial<typeof posPurchaseOrders.$inferInsert> = {
      supplier_id: supplierId,
      supplier: supplierName,
      location_id: locationId,
      store_id: storeId,
      currency: nextCurrency,
      updated_at: new Date(),
    };
    if (input.expected_arrival_at !== undefined) {
      patch.expected_arrival_at = parseOptionalDate(input.expected_arrival_at);
    }
    if (input.payment_terms !== undefined) patch.payment_terms = cleanText(input.payment_terms);
    if (input.notes !== undefined) patch.notes = cleanText(input.notes);

    if (!Array.isArray(input.items) && supplierId !== order.supplier_id) {
      // Existing lines carry the old supplier's quotes, prices and SKUs; they must be re-entered.
      const [quotedLine] = await tx
        .select({ id: posPurchaseOrderItems.id })
        .from(posPurchaseOrderItems)
        .where(eq(posPurchaseOrderItems.purchase_order_id, poId))
        .limit(1);
      if (quotedLine) {
        throw new ValidationError("Changing the supplier requires re-entering the order lines");
      }
    }

    await tx.update(posPurchaseOrders).set(patch).where(eq(posPurchaseOrders.id, poId));

    if (Array.isArray(input.items)) {
      if (!supplierId) throw new ValidationError(API_MESSAGES.supplierNotFound);
      const nextItems = await buildSnapshotLineItemsWithTx(tx, supplierId, nextCurrency, input.items);
      await tx.delete(posPurchaseOrderItems).where(eq(posPurchaseOrderItems.purchase_order_id, poId));
      await tx.insert(posPurchaseOrderItems).values(
        nextItems.map((item) => ({ ...item, purchase_order_id: poId })),
      );
    } else if (nextCurrency !== normalizePoCurrencyCode(order.currency, "MZN")) {
      const existingLines = await tx
        .select({
          id: posPurchaseOrderItems.id,
          currency: posPurchaseOrderItems.currency,
          supplier_product_id: posPurchaseOrderItems.supplier_product_id,
        })
        .from(posPurchaseOrderItems)
        .where(eq(posPurchaseOrderItems.purchase_order_id, poId));
      const quoteIds = Array.from(
        new Set(existingLines.map((l) => l.supplier_product_id).filter((id): id is string => Boolean(id))),
      );
      if (quoteIds.length > 0) {
        const quotedRows = await tx
          .select()
          .from(supplierProducts)
          .where(inArray(supplierProducts.id, quoteIds));
        const quoteMap = new Map(quotedRows.map((q) => [q.id, q]));
        const nowCheck = new Date();
        for (const line of existingLines) {
          if (line.supplier_product_id) {
            const q = quoteMap.get(line.supplier_product_id);
            if (!q) throw new NotFoundError(API_MESSAGES.supplierSkuNotFound);
            assertQuoteEligibleForImmediateOrder(q, nextCurrency, null, nowCheck);
          }
        }
      }
      await tx
        .update(posPurchaseOrderItems)
        .set({ currency: nextCurrency })
        .where(eq(posPurchaseOrderItems.purchase_order_id, poId));
    }

    await logAction(
      {
        userId: actorStaffId,
        action: "purchase_order.update",
        entityType: "purchase_order",
        entityId: poId,
        details: { patch },
      },
      tx,
    );
  });

  return getAdminPurchaseOrderDetail(poId, actor.allowedStoreId ?? null);
}

export async function confirmPurchaseOrder(poId: string, actor: PurchaseOrderActor) {
  await db.transaction(async (tx) => {
    const actorStaffId = await resolveStaffIdWithTx(tx, actor);
    const [order] = await tx
      .select()
      .from(posPurchaseOrders)
      .where(eq(posPurchaseOrders.id, poId))
      .for("update")
      .limit(1);
    if (!order) throw new NotFoundError(API_MESSAGES.poNotFound);
    assertOrderStoreScope(order.store_id, actor.allowedStoreId);
    if (order.status !== "draft") throw new ConflictError(API_MESSAGES.poDraftOnly);

    if (order.supplier_id) {
      const [sup] = await tx.select().from(suppliers).where(eq(suppliers.id, order.supplier_id)).limit(1);
      if (!sup || !sup.is_active) throw new ValidationError(API_MESSAGES.supplierInactive);
    }
    if (order.location_id) {
      await resolveLocationAndStoreWithTx(tx, order.location_id, order.store_id);
    }

    const items = await tx
      .select({
        id: posPurchaseOrderItems.id,
        currency: posPurchaseOrderItems.currency,
        supplier_product_id: posPurchaseOrderItems.supplier_product_id,
      })
      .from(posPurchaseOrderItems)
      .where(eq(posPurchaseOrderItems.purchase_order_id, poId));
    if (items.length === 0) throw new ValidationError(API_MESSAGES.poItemsRequired);

    const now = new Date();
    const orderCurrency = normalizePoCurrencyCode(order.currency, "MZN");
    const quoteIds = Array.from(
      new Set(items.map((i) => i.supplier_product_id).filter((id): id is string => Boolean(id))),
    );
    const quoteMap = new Map<string, typeof supplierProducts.$inferSelect>();
    if (quoteIds.length > 0) {
      const quotedRows = await tx
        .select()
        .from(supplierProducts)
        .where(inArray(supplierProducts.id, quoteIds));
      for (const q of quotedRows) {
        quoteMap.set(q.id, q);
      }
    }
    for (const item of items) {
      const itemCurrency = normalizePoCurrencyCode(item.currency, orderCurrency);
      if (itemCurrency !== orderCurrency) {
        throw new ValidationError(API_MESSAGES.poCurrencyMismatch);
      }
      if (item.supplier_product_id) {
        const quote = quoteMap.get(item.supplier_product_id);
        if (!quote || quote.supplier_id !== order.supplier_id) {
          throw new NotFoundError(API_MESSAGES.supplierSkuNotFound);
        }
        assertQuoteEligibleForImmediateOrder(quote, orderCurrency, itemCurrency, now);
      }
    }
    await tx
      .update(posPurchaseOrders)
      .set({
        status: "ordered",
        confirmed_by: actorStaffId,
        confirmed_at: now,
        updated_at: now,
      })
      .where(eq(posPurchaseOrders.id, poId));

    await logAction(
      {
        userId: actorStaffId,
        action: "purchase_order.confirm",
        entityType: "purchase_order",
        entityId: poId,
        details: { from_status: "draft", to_status: "ordered" },
      },
      tx,
    );
  });

  return getAdminPurchaseOrderDetail(poId, actor.allowedStoreId ?? null);
}

export async function cancelPurchaseOrder(poId: string, reason: string | null, actor: PurchaseOrderActor) {
  await db.transaction(async (tx) => {
    const actorStaffId = await resolveStaffIdWithTx(tx, actor);
    const [order] = await tx
      .select()
      .from(posPurchaseOrders)
      .where(eq(posPurchaseOrders.id, poId))
      .for("update")
      .limit(1);
    if (!order) throw new NotFoundError(API_MESSAGES.poNotFound);
    assertOrderStoreScope(order.store_id, actor.allowedStoreId);
    if (order.status !== "draft" && order.status !== "ordered") {
      throw new ConflictError(API_MESSAGES.poCannotCancel);
    }

    const items = await tx
      .select({
        received_qty: posPurchaseOrderItems.received_qty,
        rejected_qty: posPurchaseOrderItems.rejected_qty,
      })
      .from(posPurchaseOrderItems)
      .where(eq(posPurchaseOrderItems.purchase_order_id, poId));
    if (items.some((i) => i.received_qty > 0 || i.rejected_qty > 0)) {
      throw new ConflictError(API_MESSAGES.poCannotCancel);
    }

    const now = new Date();
    const cancelNote = cleanText(reason)
      ? [order.notes, `Cancelled: ${cleanText(reason)}`].filter(Boolean).join("\n")
      : order.notes;

    await tx
      .update(posPurchaseOrders)
      .set({
        status: "cancelled",
        cancelled_at: now,
        updated_at: now,
        notes: cancelNote,
      })
      .where(eq(posPurchaseOrders.id, poId));

    await logAction(
      {
        userId: actorStaffId,
        action: "purchase_order.cancel",
        entityType: "purchase_order",
        entityId: poId,
        details: { from_status: order.status, to_status: "cancelled", reason: cleanText(reason) },
      },
      tx,
    );
  });

  return getAdminPurchaseOrderDetail(poId, actor.allowedStoreId ?? null);
}

export async function listAdminPurchaseOrders(filters: {
  search?: string;
  status?: string;
  supplierId?: string;
  locationId?: string;
  allowedStoreId?: string | null;
  etaFrom?: string;
  etaTo?: string;
  overdueOnly?: boolean;
  page?: number;
  pageSize?: number;
} = {}) {
  const page = Number.isFinite(filters.page) && filters.page && filters.page > 0 ? Math.floor(filters.page) : 1;
  const pageSize = Number.isFinite(filters.pageSize) && filters.pageSize && filters.pageSize > 0
    ? Math.min(100, Math.floor(filters.pageSize))
    : 20;

  const conditions = [];
  if (filters.allowedStoreId) {
    conditions.push(eq(posPurchaseOrders.store_id, filters.allowedStoreId));
  }
  const search = filters.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(or(like(posPurchaseOrders.number, pattern), like(posPurchaseOrders.supplier, pattern))!);
  }
  if (filters.status && filters.status !== "all") {
    conditions.push(eq(posPurchaseOrders.status, filters.status));
  }
  if (filters.supplierId && filters.supplierId !== "all") {
    conditions.push(eq(posPurchaseOrders.supplier_id, filters.supplierId));
  }
  if (filters.locationId && filters.locationId !== "all") {
    conditions.push(eq(posPurchaseOrders.location_id, filters.locationId));
  }
  if (filters.etaFrom) {
    const d = parseOptionalDate(filters.etaFrom);
    if (d) conditions.push(gte(posPurchaseOrders.expected_arrival_at, d));
  }
  if (filters.etaTo) {
    const d = parseOptionalDate(filters.etaTo);
    if (d) conditions.push(lte(posPurchaseOrders.expected_arrival_at, d));
  }
  if (filters.overdueOnly) {
    conditions.push(inArray(posPurchaseOrders.status, ["ordered", "partially_received"]));
    conditions.push(sql`${posPurchaseOrders.expected_arrival_at} IS NOT NULL AND ${posPurchaseOrders.expected_arrival_at} < NOW()`);
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const [{ total }] = await db
    .select({ total: sql<number>`COUNT(*)` })
    .from(posPurchaseOrders)
    .where(whereClause);

  const orders = await db
    .select({
      po: posPurchaseOrders,
      supplier_code: suppliers.code,
      supplier_name: suppliers.name,
      warehouse_name: warehouses.name,
      store_name: stores.name,
    })
    .from(posPurchaseOrders)
    .leftJoin(suppliers, eq(posPurchaseOrders.supplier_id, suppliers.id))
    .leftJoin(warehouses, eq(posPurchaseOrders.location_id, warehouses.id))
    .leftJoin(stores, eq(posPurchaseOrders.store_id, stores.id))
    .where(whereClause)
    .orderBy(desc(posPurchaseOrders.created_at))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const poIds = orders.map((o) => o.po.id);
  const itemAggMap = new Map<string, {
    lineCount: number;
    orderedQty: number;
    receivedQty: number;
    rejectedQty: number;
    totalAmount: number;
  }>();

  if (poIds.length > 0) {
    const itemRows = await db
      .select({
        purchase_order_id: posPurchaseOrderItems.purchase_order_id,
        ordered_qty: posPurchaseOrderItems.ordered_qty,
        received_qty: posPurchaseOrderItems.received_qty,
        rejected_qty: posPurchaseOrderItems.rejected_qty,
        unit_cost: posPurchaseOrderItems.unit_cost,
        line_total: posPurchaseOrderItems.line_total,
      })
      .from(posPurchaseOrderItems)
      .where(inArray(posPurchaseOrderItems.purchase_order_id, poIds));

    for (const r of itemRows) {
      const cur = itemAggMap.get(r.purchase_order_id) ?? {
        lineCount: 0,
        orderedQty: 0,
        receivedQty: 0,
        rejectedQty: 0,
        totalAmount: 0,
      };
      cur.lineCount += 1;
      cur.orderedQty += Number(r.ordered_qty || 0);
      cur.receivedQty += Number(r.received_qty || 0);
      cur.rejectedQty += Number(r.rejected_qty || 0);
      const lt = r.line_total !== null ? Number(r.line_total) : Number(r.ordered_qty || 0) * Number(r.unit_cost || 0);
      cur.totalAmount += Number.isFinite(lt) ? lt : 0;
      itemAggMap.set(r.purchase_order_id, cur);
    }
  }

  return {
    data: orders.map(({ po, supplier_code, supplier_name, warehouse_name, store_name }) => {
      const agg = itemAggMap.get(po.id) ?? { lineCount: 0, orderedQty: 0, receivedQty: 0, rejectedQty: 0, totalAmount: 0 };
      const inTransitQty = ACTIVE_IN_TRANSIT_STATUSES.has(po.status)
        ? Math.max(0, agg.orderedQty - agg.receivedQty - agg.rejectedQty)
        : 0;
      return {
        ...po,
        supplier_code,
        supplier_name: supplier_name ?? po.supplier,
        warehouse_name,
        store_name,
        line_count: agg.lineCount,
        total_ordered_qty: agg.orderedQty,
        total_received_qty: agg.receivedQty,
        total_rejected_qty: agg.rejectedQty,
        in_transit_qty: inTransitQty,
        total_amount: agg.totalAmount.toFixed(2),
      };
    }),
    total: Number(total || 0),
    page,
    pageSize,
  };
}

export async function getAdminPurchaseOrderDetail(poId: string, allowedStoreId: string | null = null) {
  const [headerRow] = await db
    .select({
      po: posPurchaseOrders,
      supplier_code: suppliers.code,
      supplier_name: suppliers.name,
      supplier_is_active: suppliers.is_active,
      warehouse_name: warehouses.name,
      store_name: stores.name,
    })
    .from(posPurchaseOrders)
    .leftJoin(suppliers, eq(posPurchaseOrders.supplier_id, suppliers.id))
    .leftJoin(warehouses, eq(posPurchaseOrders.location_id, warehouses.id))
    .leftJoin(stores, eq(posPurchaseOrders.store_id, stores.id))
    .where(eq(posPurchaseOrders.id, poId))
    .limit(1);

  if (!headerRow) throw new NotFoundError(API_MESSAGES.poNotFound);
  assertOrderStoreScope(headerRow.po.store_id, allowedStoreId);

  const items = await db
    .select({
      item: posPurchaseOrderItems,
      product_title: products.title,
      product_barcode: products.barcode,
      variant_title: productVariants.title,
      variant_sku: productVariants.sku,
      variant_barcode: productVariants.barcode,
    })
    .from(posPurchaseOrderItems)
    .innerJoin(products, eq(posPurchaseOrderItems.product_id, products.id))
    .leftJoin(productVariants, eq(posPurchaseOrderItems.variant_id, productVariants.id))
    .where(eq(posPurchaseOrderItems.purchase_order_id, poId));

  const [audits, receipts] = await Promise.all([
    db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entity_type, "purchase_order"), eq(auditLogs.entity_id, poId)))
      .orderBy(desc(auditLogs.created_at))
      .limit(50),
    listPurchaseOrderReceipts(poId, allowedStoreId),
  ]);

  const totalOrderedQty = items.reduce((sum, r) => sum + Number(r.item.ordered_qty || 0), 0);
  const totalReceivedQty = items.reduce((sum, r) => sum + Number(r.item.received_qty || 0), 0);
  const totalRejectedQty = items.reduce((sum, r) => sum + Number(r.item.rejected_qty || 0), 0);
  const totalAmount = items.reduce((sum, r) => {
    const lt = r.item.line_total !== null
      ? Number(r.item.line_total)
      : Number(r.item.ordered_qty || 0) * Number(r.item.unit_cost || 0);
    return sum + lt;
  }, 0);

  return {
    order: {
      ...headerRow.po,
      supplier_code: headerRow.supplier_code,
      supplier_name: headerRow.supplier_name ?? headerRow.po.supplier,
      supplier_is_active: headerRow.supplier_is_active,
      warehouse_name: headerRow.warehouse_name,
      store_name: headerRow.store_name,
      total_ordered_qty: totalOrderedQty,
      total_received_qty: totalReceivedQty,
      total_rejected_qty: totalRejectedQty,
      in_transit_qty: ACTIVE_IN_TRANSIT_STATUSES.has(headerRow.po.status)
        ? Math.max(0, totalOrderedQty - totalReceivedQty - totalRejectedQty)
        : 0,
      total_amount: totalAmount.toFixed(2),
    },
    items: items.map(({ item, product_title, product_barcode, variant_title, variant_sku, variant_barcode }) => ({
      ...item,
      product_title,
      product_barcode,
      variant_title,
      variant_sku,
      variant_barcode,
      remaining_qty: ACTIVE_IN_TRANSIT_STATUSES.has(headerRow.po.status)
        ? Math.max(0, item.ordered_qty - item.received_qty - item.rejected_qty)
        : 0,
      computed_line_total: item.line_total !== null
        ? item.line_total
        : (item.ordered_qty * Number(item.unit_cost)).toFixed(2),
    })),
    receipts,
    auditHistory: audits,
  };
}

export async function getSkuInTransitSummary(filters: {
  productId?: string;
  variantId?: string | null;
  warehouseId?: string | null;
  allowedStoreId?: string | null;
} = {}) {
  const poConditions = [inArray(posPurchaseOrders.status, ["ordered", "partially_received"])];
  if (filters.allowedStoreId) {
    poConditions.push(eq(posPurchaseOrders.store_id, filters.allowedStoreId));
  }
  if (filters.warehouseId) {
    poConditions.push(eq(posPurchaseOrders.location_id, filters.warehouseId));
  }
  if (filters.productId) {
    poConditions.push(eq(posPurchaseOrderItems.product_id, filters.productId));
  }
  if (filters.variantId !== undefined) {
    poConditions.push(
      filters.variantId === null
        ? isNull(posPurchaseOrderItems.variant_id)
        : eq(posPurchaseOrderItems.variant_id, filters.variantId),
    );
  }

  const poRows = await db
    .select({
      product_id: posPurchaseOrderItems.product_id,
      variant_id: posPurchaseOrderItems.variant_id,
      warehouse_id: posPurchaseOrders.location_id,
      warehouse_name: warehouses.name,
      ordered_qty: posPurchaseOrderItems.ordered_qty,
      received_qty: posPurchaseOrderItems.received_qty,
      rejected_qty: posPurchaseOrderItems.rejected_qty,
    })
    .from(posPurchaseOrderItems)
    .innerJoin(posPurchaseOrders, eq(posPurchaseOrderItems.purchase_order_id, posPurchaseOrders.id))
    .leftJoin(warehouses, eq(posPurchaseOrders.location_id, warehouses.id))
    .where(and(...poConditions));

  const invConditions = [];
  if (filters.productId) invConditions.push(eq(inventory.product_id, filters.productId));
  if (filters.variantId !== undefined) {
    invConditions.push(
      filters.variantId === null ? isNull(inventory.variant_id) : eq(inventory.variant_id, filters.variantId),
    );
  }
  if (filters.warehouseId) invConditions.push(eq(inventory.warehouse_id, filters.warehouseId));

  const invRows = await db
    .select({
      product_id: inventory.product_id,
      variant_id: inventory.variant_id,
      warehouse_id: inventory.warehouse_id,
      stock: inventory.stock,
    })
    .from(inventory)
    .where(invConditions.length > 0 ? and(...invConditions) : undefined);

  const bySkuMap = new Map<
    string,
    { product_id: string; variant_id: string | null; warehouse_id: string | null; in_transit_qty: number }
  >();
  let inTransitTotal = 0;
  for (const r of poRows) {
    const qty = Math.max(0, Number(r.ordered_qty || 0) - Number(r.received_qty || 0) - Number(r.rejected_qty || 0));
    inTransitTotal += qty;
    if (qty > 0) {
      const key = `${r.product_id}|${r.variant_id || ""}|${r.warehouse_id || ""}`;
      const prev = bySkuMap.get(key);
      if (prev) {
        prev.in_transit_qty += qty;
      } else {
        bySkuMap.set(key, {
          product_id: r.product_id,
          variant_id: r.variant_id ?? null,
          warehouse_id: r.warehouse_id ?? null,
          in_transit_qty: qty,
        });
      }
    }
  }
  const availableStock = invRows.reduce((sum, r) => sum + Number(r.stock || 0), 0);

  return {
    in_transit_qty: inTransitTotal,
    available_stock: availableStock,
    open_po_lines: poRows.length,
    by_sku: Array.from(bySkuMap.values()),
  };
}

export async function exportPurchaseOrdersCsv(
  options: { poId?: string } & Parameters<typeof listAdminPurchaseOrders>[0] = {},
) {
  const { createCsvResponse } = await import("@/lib/csv");
  const headers = [
    "PO Number",
    "Status",
    "Supplier",
    "Warehouse",
    "Expected Arrival",
    "Payment Terms",
    "Currency",
    "Product",
    "Variant",
    "SKU",
    "Supplier SKU",
    "Purchase Unit",
    "Pack Size",
    "Purchase Qty",
    "Ordered Base Qty",
    "Received Qty",
    "In Transit Qty",
    "Base Unit Cost",
    "Line Total",
  ];

  const mapOrderRows = (
    po: {
      number: string;
      status: string;
      supplier_name?: string | null;
      supplier: string;
      warehouse_name?: string | null;
      store_name?: string | null;
      expected_arrival_at?: Date | string | null;
      payment_terms?: string | null;
      currency?: string | null;
    },
    items: Array<{
      product_title: string;
      variant_title?: string | null;
      variant_sku?: string | null;
      supplier_sku?: string | null;
      purchase_unit: string;
      pack_size: number;
      purchase_qty: number;
      ordered_qty: number;
      received_qty: number;
      rejected_qty?: number | null;
      remaining_qty?: number;
      unit_cost: string;
      currency?: string | null;
      line_total?: string | null;
      computed_line_total?: string;
    }>,
  ): string[][] => {
    const out: string[][] = [];
    const activeTransit = ACTIVE_IN_TRANSIT_STATUSES.has(po.status);
    for (const item of items) {
      const remainingQty = item.remaining_qty ?? (
        activeTransit
          ? Math.max(0, Number(item.ordered_qty || 0) - Number(item.received_qty || 0) - Number(item.rejected_qty || 0))
          : 0
      );
      const lineTotal = item.computed_line_total ?? (
        item.line_total !== null && item.line_total !== undefined
          ? String(item.line_total)
          : (Number(item.ordered_qty || 0) * Number(item.unit_cost || 0)).toFixed(2)
      );
      out.push([
        po.number,
        po.status,
        po.supplier_name || po.supplier,
        po.warehouse_name || po.store_name || "",
        po.expected_arrival_at ? new Date(po.expected_arrival_at).toISOString().slice(0, 10) : "",
        po.payment_terms || "",
        item.currency || po.currency || "MZN",
        item.product_title,
        item.variant_title || "",
        item.variant_sku || "",
        item.supplier_sku || "",
        item.purchase_unit,
        String(item.pack_size),
        String(item.purchase_qty),
        String(item.ordered_qty),
        String(item.received_qty),
        String(remainingQty),
        String(item.unit_cost),
        lineTotal,
      ]);
    }
    return out;
  };

  const poPageSize = 100;
  const fetchPage = async (poOffset: number) => {
    if (options.poId) {
      if (poOffset > 0) return { rows: [], nextOffset: null };
      const detail = await getAdminPurchaseOrderDetail(options.poId, options.allowedStoreId ?? null);
      return { rows: mapOrderRows(detail.order, detail.items), nextOffset: null };
    }
    const page = Math.floor(poOffset / poPageSize) + 1;
    const list = await listAdminPurchaseOrders({ ...options, page, pageSize: poPageSize });
    if (list.data.length === 0) {
      return { rows: [], nextOffset: null };
    }

    const poIds = list.data.map((po) => po.id);
    const itemRows = await db
      .select({
        item: posPurchaseOrderItems,
        product_title: products.title,
        variant_title: productVariants.title,
        variant_sku: productVariants.sku,
      })
      .from(posPurchaseOrderItems)
      .innerJoin(products, eq(posPurchaseOrderItems.product_id, products.id))
      .leftJoin(productVariants, eq(posPurchaseOrderItems.variant_id, productVariants.id))
      .where(inArray(posPurchaseOrderItems.purchase_order_id, poIds));

    const itemsByPo = new Map<string, Array<typeof itemRows[number]["item"] & {
      product_title: string;
      variant_title: string | null;
      variant_sku: string | null;
    }>>();
    for (const r of itemRows) {
      const bucket = itemsByPo.get(r.item.purchase_order_id) ?? [];
      bucket.push({
        ...r.item,
        product_title: r.product_title,
        variant_title: r.variant_title,
        variant_sku: r.variant_sku,
      });
      itemsByPo.set(r.item.purchase_order_id, bucket);
    }

    const pageRows: string[][] = [];
    for (const po of list.data) {
      pageRows.push(...mapOrderRows(po, itemsByPo.get(po.id) ?? []));
    }
    const consumed = poOffset + list.data.length;
    return {
      rows: pageRows,
      nextOffset: consumed < list.total ? consumed : null,
    };
  };

  return createCsvResponse(headers, fetchPage, {
    filename: `${options.poId ? `po-${options.poId}` : "purchase-orders"}.csv`,
    bom: true,
    pageSize: poPageSize,
  });
}
