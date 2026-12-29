import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, like, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { API_MESSAGES } from "@/lib/api-messages";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { logAction } from "@/services/admin/audit-service";
import {
  products,
  productVariants,
  supplierProducts,
  suppliers,
} from "@/storage/database/shared/schema";

interface SupplierSourcingActor {
  id?: string | null;
  staffId?: string | null;
}

interface UpsertSupplierSkuInput {
  id?: string | null;
  supplier_id: string;
  product_id: string;
  variant_id?: string | null;
  supplier_sku?: string | null;
  purchase_unit?: string | null;
  pack_size?: number | string | null;
  moq?: number | string | null;
  unit_price: number | string;
  currency?: string | null;
  lead_time_days?: number | string | null;
  effective_from?: string | Date | null;
  is_preferred?: boolean;
  is_active?: boolean;
  notes?: string | null;
}

export function computeBaseUnitPrice(unitPrice: number | string, packSize: number | string): number {
  const price = Number(unitPrice);
  const pack = Math.max(1, Math.floor(Number(packSize) || 1));
  if (!Number.isFinite(price) || price < 0) return 0;
  return Number((price / pack).toFixed(4));
}

export function buildPoDraftPresetFromQuote(
  quote: {
    id: string;
    supplier_id: string;
    supplier_name?: string | null;
    product_id: string;
    variant_id: string | null;
    supplier_sku: string | null;
    purchase_unit: string;
    pack_size: number;
    moq: number;
    unit_price: string | number;
    currency: string;
  },
  purchaseQty?: number,
) {
  const packSize = Math.max(1, Math.floor(Number(quote.pack_size) || 1));
  const moq = Math.max(1, Math.floor(Number(quote.moq) || 1));
  const requestedBoxes = purchaseQty !== undefined
    ? Math.max(1, Math.floor(Number(purchaseQty) || 1))
    : moq;
  const packPrice = Number(quote.unit_price);
  const orderedQty = requestedBoxes * packSize;
  const baseUnitCost = packPrice / packSize;
  const lineTotal = requestedBoxes * packPrice;

  return {
    quote_id: quote.id,
    supplier_id: quote.supplier_id,
    supplier_name: quote.supplier_name ?? null,
    product_id: quote.product_id,
    variant_id: quote.variant_id,
    supplier_sku: quote.supplier_sku,
    purchase_unit: quote.purchase_unit,
    pack_size: packSize,
    moq,
    purchase_qty: requestedBoxes,
    ordered_qty: orderedQty,
    pack_price: packPrice.toFixed(2),
    unit_cost: baseUnitCost.toFixed(2),
    base_unit_price: Number(baseUnitCost.toFixed(4)),
    line_total: lineTotal.toFixed(2),
    currency: quote.currency,
    below_moq: requestedBoxes < moq,
  };
}

function cleanOptionalString(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  return trimmed || null;
}

function enrichSupplierSkuRow<T extends {
  id: string;
  supplier_id: string;
  product_id: string;
  variant_id: string | null;
  supplier_sku: string | null;
  purchase_unit: string;
  pack_size: number;
  moq: number;
  unit_price: string;
  currency: string;
  lead_time_days: number | null;
  effective_from: Date;
  is_preferred: boolean;
  is_active: boolean;
  notes: string | null;
}>(row: T, supplierName?: string | null, nowMs: number = Date.now()) {
  const baseUnitPrice = computeBaseUnitPrice(row.unit_price, row.pack_size);
  const currency = String(row.currency || "MZN").trim().toUpperCase() || "MZN";
  const effectiveMs = new Date(row.effective_from).getTime();
  const isEffective = Number.isFinite(effectiveMs) ? effectiveMs <= nowMs : true;
  return {
    ...row,
    currency,
    unit_price: Number(row.unit_price).toFixed(2),
    base_unit_price: baseUnitPrice,
    base_unit_cost: (Number(row.unit_price) / Math.max(1, row.pack_size)).toFixed(2),
    is_effective: isEffective,
    po_preset: buildPoDraftPresetFromQuote({
      ...row,
      currency,
      supplier_name: supplierName ?? null,
    }),
  };
}

interface SupplierQuoteComparable {
  id: string;
  variant_id: string | null;
  currency: string;
  base_unit_price: number;
  effective_from: Date | string;
  is_preferred: boolean;
  is_active: boolean;
  supplier_is_active: boolean;
}

export function evaluateSupplierQuotesComparison<T extends SupplierQuoteComparable>(
  quotes: T[],
  now: Date = new Date(),
) {
  const nowMs = now.getTime();
  const withEffective = quotes.map((q) => {
    const currency = String(q.currency || "MZN").trim().toUpperCase() || "MZN";
    const effMs = new Date(q.effective_from).getTime();
    const isEffective = Number.isFinite(effMs) ? effMs <= nowMs : true;
    return {
      ...q,
      currency,
      is_effective: isEffective,
    };
  });

  withEffective.sort((a, b) => {
    const aActiveEff = a.is_active && a.supplier_is_active && a.is_effective ? 1 : 0;
    const bActiveEff = b.is_active && b.supplier_is_active && b.is_effective ? 1 : 0;
    if (aActiveEff !== bActiveEff) return bActiveEff - aActiveEff;
    const aActive = a.is_active && a.supplier_is_active ? 1 : 0;
    const bActive = b.is_active && b.supplier_is_active ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    if (a.currency !== b.currency) return a.currency.localeCompare(b.currency);
    if (a.is_preferred !== b.is_preferred) return a.is_preferred ? -1 : 1;
    if (a.base_unit_price !== b.base_unit_price) return a.base_unit_price - b.base_unit_price;
    return new Date(b.effective_from).getTime() - new Date(a.effective_from).getTime();
  });

  const bestByBucket = new Map<string, (typeof withEffective)[number]>();
  for (const q of withEffective) {
    if (!q.is_active || !q.supplier_is_active || !q.is_effective) continue;
    const key = `${q.variant_id ?? ""}::${q.currency}`;
    const existing = bestByBucket.get(key);
    if (
      !existing ||
      q.base_unit_price < existing.base_unit_price ||
      (q.base_unit_price === existing.base_unit_price && q.is_preferred && !existing.is_preferred)
    ) {
      bestByBucket.set(key, q);
    }
  }

  const lowestIds = new Set(Array.from(bestByBucket.values()).map((q) => q.id));
  const lowestByCurrency = Array.from(bestByBucket.values()).map((q) => ({
    quote_id: q.id,
    variant_id: q.variant_id,
    currency: q.currency,
    base_unit_price: q.base_unit_price,
  }));
  const distinctCurrencies = Array.from(new Set(lowestByCurrency.map((x) => x.currency)));
  const singleCurrencyLowest =
    distinctCurrencies.length === 1
      ? lowestByCurrency.reduce<(typeof lowestByCurrency)[number] | null>(
          (best, cur) => (!best || cur.base_unit_price < best.base_unit_price ? cur : best),
          null,
        )
      : null;

  return {
    quotes: withEffective.map((q) => ({
      ...q,
      is_lowest_price: lowestIds.has(q.id),
    })),
    has_multiple_currencies: distinctCurrencies.length > 1,
    lowest_by_currency: lowestByCurrency,
    lowest_quote_id: singleCurrencyLowest?.quote_id ?? null,
    lowest_base_unit_price: singleCurrencyLowest?.base_unit_price ?? null,
  };
}

export async function listSupplierSkus(
  supplierId: string,
  search?: string,
  pagination?: { offset?: number; limit?: number },
) {
  const [supplier] = await db
    .select({ id: suppliers.id, name: suppliers.name, code: suppliers.code, is_active: suppliers.is_active })
    .from(suppliers)
    .where(eq(suppliers.id, supplierId))
    .limit(1);
  if (!supplier) {
    throw new NotFoundError(API_MESSAGES.supplierNotFound);
  }

  const conditions = [eq(supplierProducts.supplier_id, supplierId)];
  const trimmed = search?.trim();
  if (trimmed) {
    const pattern = `%${trimmed}%`;
    conditions.push(
      or(
        like(supplierProducts.supplier_sku, pattern),
        like(products.title, pattern),
        like(products.barcode, pattern),
        like(productVariants.title, pattern),
        like(productVariants.sku, pattern),
        like(productVariants.barcode, pattern),
      )!,
    );
  }

  const baseQuery = db
    .select({
      quote: supplierProducts,
      product_title: products.title,
      product_barcode: products.barcode,
      variant_title: productVariants.title,
      variant_sku: productVariants.sku,
      variant_barcode: productVariants.barcode,
      variant_price: productVariants.price,
      product_price: products.price,
    })
    .from(supplierProducts)
    .innerJoin(products, eq(supplierProducts.product_id, products.id))
    .leftJoin(productVariants, eq(supplierProducts.variant_id, productVariants.id))
    .where(and(...conditions))
    .orderBy(
      desc(supplierProducts.is_active),
      desc(supplierProducts.is_preferred),
      desc(supplierProducts.effective_from),
      supplierProducts.id,
    );

  const hasLimit =
    typeof pagination?.limit === "number" && Number.isFinite(pagination.limit) && pagination.limit > 0;
  const rows = hasLimit
    ? await baseQuery
        .limit(Math.trunc(pagination!.limit!))
        .offset(Math.max(0, Math.trunc(pagination?.offset ?? 0)))
    : await baseQuery;

  return {
    supplier,
    items: rows.map((r) => ({
      ...enrichSupplierSkuRow(r.quote, supplier.name),
      product_title: r.product_title,
      product_barcode: r.product_barcode,
      variant_title: r.variant_title,
      variant_sku: r.variant_sku,
      variant_barcode: r.variant_barcode,
      catalog_price: r.variant_price ?? r.product_price,
    })),
  };
}

export async function listProductSupplierQuotes(productId: string, variantId?: string | null) {
  const [product] = await db
    .select({ id: products.id, title: products.title, price: products.price, barcode: products.barcode })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1);
  if (!product) {
    throw new NotFoundError(API_MESSAGES.productNotFound);
  }

  const conditions = [eq(supplierProducts.product_id, productId)];
  if (variantId !== undefined) {
    conditions.push(
      variantId === null ? isNull(supplierProducts.variant_id) : eq(supplierProducts.variant_id, variantId),
    );
  }

  const rows = await db
    .select({
      quote: supplierProducts,
      supplier_name: suppliers.name,
      supplier_code: suppliers.code,
      supplier_active: suppliers.is_active,
      variant_title: productVariants.title,
      variant_sku: productVariants.sku,
    })
    .from(supplierProducts)
    .innerJoin(suppliers, eq(supplierProducts.supplier_id, suppliers.id))
    .leftJoin(productVariants, eq(supplierProducts.variant_id, productVariants.id))
    .where(and(...conditions));

  const now = new Date();
  const enriched = rows.map((r) => ({
    ...enrichSupplierSkuRow(r.quote, r.supplier_name, now.getTime()),
    supplier_name: r.supplier_name,
    supplier_code: r.supplier_code,
    supplier_is_active: Boolean(r.supplier_active),
    variant_title: r.variant_title,
    variant_sku: r.variant_sku,
  }));

  const comparison = evaluateSupplierQuotesComparison(enriched, now);

  return {
    product,
    ...comparison,
  };
}

export async function upsertSupplierSkuQuote(
  input: UpsertSupplierSkuInput,
  actor: SupplierSourcingActor = {},
) {
  const packSize = input.pack_size !== undefined && input.pack_size !== null ? Number(input.pack_size) : 1;
  const moq = input.moq !== undefined && input.moq !== null ? Number(input.moq) : 1;
  const unitPrice = Number(input.unit_price);
  const leadTimeDays =
    input.lead_time_days !== undefined && input.lead_time_days !== null && input.lead_time_days !== ""
      ? Number(input.lead_time_days)
      : null;

  if (!Number.isInteger(packSize) || packSize <= 0 || !Number.isInteger(moq) || moq <= 0) {
    throw new ValidationError(API_MESSAGES.supplierSkuInvalidPack);
  }
  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    throw new ValidationError(API_MESSAGES.supplierSkuInvalidPrice);
  }
  if (leadTimeDays !== null && (!Number.isInteger(leadTimeDays) || leadTimeDays < 0)) {
    throw new ValidationError("lead_time_days must be a non-negative integer");
  }

  const variantId = cleanOptionalString(input.variant_id);
  const purchaseUnit = cleanOptionalString(input.purchase_unit) || "unit";
  const currency = (cleanOptionalString(input.currency) || "MZN").toUpperCase().slice(0, 8);
  const effectiveFrom = input.effective_from ? new Date(input.effective_from) : new Date();
  if (Number.isNaN(effectiveFrom.getTime())) {
    throw new ValidationError("Invalid effective_from timestamp");
  }
  // Truncate milliseconds so MySQL DATETIME(0) never rounds the timestamp up into the future.
  effectiveFrom.setMilliseconds(0);

  return db.transaction(async (tx) => {
    const [supplier] = await tx
      .select()
      .from(suppliers)
      .where(eq(suppliers.id, input.supplier_id))
      .limit(1);
    if (!supplier) {
      throw new NotFoundError(API_MESSAGES.supplierNotFound);
    }
    if (!supplier.is_active) {
      throw new ValidationError(API_MESSAGES.supplierInactive);
    }

    const [product] = await tx
      .select({ id: products.id, title: products.title })
      .from(products)
      .where(eq(products.id, input.product_id))
      .limit(1);
    if (!product) {
      throw new NotFoundError(API_MESSAGES.productNotFound);
    }

    if (variantId) {
      const [variant] = await tx
        .select({ id: productVariants.id })
        .from(productVariants)
        .where(and(eq(productVariants.id, variantId), eq(productVariants.product_id, input.product_id)))
        .limit(1);
      if (!variant) {
        throw new ValidationError(API_MESSAGES.inventoryProductVariantMismatch);
      }
    }

    const isPreferred = input.is_preferred === true;
    if (isPreferred) {
      await tx
        .update(supplierProducts)
        .set({ is_preferred: false, updated_at: new Date() })
        .where(
          and(
            eq(supplierProducts.product_id, input.product_id),
            variantId === null
              ? isNull(supplierProducts.variant_id)
              : eq(supplierProducts.variant_id, variantId),
          ),
        );
    }

    const actorId = actor.staffId || actor.id || null;
    const now = new Date();
    const values = {
      supplier_id: input.supplier_id,
      product_id: input.product_id,
      variant_id: variantId,
      supplier_sku: cleanOptionalString(input.supplier_sku),
      purchase_unit: purchaseUnit,
      pack_size: packSize,
      moq,
      unit_price: unitPrice.toFixed(2),
      currency,
      lead_time_days: leadTimeDays,
      effective_from: effectiveFrom,
      is_preferred: isPreferred,
      is_active: input.is_active !== false,
      notes: cleanOptionalString(input.notes),
      updated_at: now,
    };

    const existingId = cleanOptionalString(input.id);
    if (existingId) {
      const [before] = await tx
        .select()
        .from(supplierProducts)
        .where(eq(supplierProducts.id, existingId))
        .limit(1);
      if (!before || before.supplier_id !== supplier.id || before.product_id !== input.product_id) {
        throw new NotFoundError(API_MESSAGES.supplierSkuNotFound);
      }
      await tx
        .update(supplierProducts)
        .set(values)
        .where(eq(supplierProducts.id, existingId));
      const [updated] = await tx
        .select()
        .from(supplierProducts)
        .where(eq(supplierProducts.id, existingId))
        .limit(1);
      await logAction(
        {
          userId: actorId,
          action: "supplier_sku.update",
          entityType: "supplier_sku",
          entityId: existingId,
          details: { before, after: updated },
        },
        tx,
      );
      return enrichSupplierSkuRow(updated, supplier.name);
    }

    const id = randomUUID();
    await tx.insert(supplierProducts).values({
      id,
      ...values,
      created_at: now,
    });
    const [created] = await tx
      .select()
      .from(supplierProducts)
      .where(eq(supplierProducts.id, id))
      .limit(1);
    await logAction(
      {
        userId: actorId,
        action: "supplier_sku.create",
        entityType: "supplier_sku",
        entityId: id,
        details: { created },
      },
      tx,
    );
    return enrichSupplierSkuRow(created, supplier.name);
  });
}

export async function updateSupplierSkuStatusOrPreferred(
  quoteId: string,
  updates: { is_preferred?: boolean; is_active?: boolean },
  actor: SupplierSourcingActor = {},
  expectedSupplierId?: string,
  expectedProductId?: string,
) {
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(supplierProducts)
      .where(eq(supplierProducts.id, quoteId))
      .limit(1);
    if (
      !before ||
      (expectedSupplierId && before.supplier_id !== expectedSupplierId) ||
      (expectedProductId && before.product_id !== expectedProductId)
    ) {
      throw new NotFoundError(API_MESSAGES.supplierSkuNotFound);
    }

    if (updates.is_preferred === true) {
      await tx
        .update(supplierProducts)
        .set({ is_preferred: false, updated_at: new Date() })
        .where(
          and(
            eq(supplierProducts.product_id, before.product_id),
            before.variant_id === null
              ? isNull(supplierProducts.variant_id)
              : eq(supplierProducts.variant_id, before.variant_id),
          ),
        );
    }

    const patch: Partial<typeof supplierProducts.$inferInsert> = {
      updated_at: new Date(),
    };
    if (updates.is_preferred !== undefined) patch.is_preferred = Boolean(updates.is_preferred);
    if (updates.is_active !== undefined) patch.is_active = Boolean(updates.is_active);

    await tx
      .update(supplierProducts)
      .set(patch)
      .where(eq(supplierProducts.id, quoteId));

    const [after] = await tx
      .select()
      .from(supplierProducts)
      .where(eq(supplierProducts.id, quoteId))
      .limit(1);

    await logAction(
      {
        userId: actor.staffId || actor.id || null,
        action: "supplier_sku.update",
        entityType: "supplier_sku",
        entityId: quoteId,
        details: { before, after },
      },
      tx,
    );

    return enrichSupplierSkuRow(after);
  });
}

export async function deleteSupplierSkuQuote(
  quoteId: string,
  actor: SupplierSourcingActor = {},
  expectedSupplierId?: string,
) {
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(supplierProducts)
      .where(eq(supplierProducts.id, quoteId))
      .limit(1);
    if (!before || (expectedSupplierId && before.supplier_id !== expectedSupplierId)) {
      throw new NotFoundError(API_MESSAGES.supplierSkuNotFound);
    }
    await tx.delete(supplierProducts).where(eq(supplierProducts.id, quoteId));
    await logAction(
      {
        userId: actor.staffId || actor.id || null,
        action: "supplier_sku.delete",
        entityType: "supplier_sku",
        entityId: quoteId,
        details: { before },
      },
      tx,
    );
    return { deleted: true, id: quoteId };
  });
}
