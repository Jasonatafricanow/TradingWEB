import { and, desc, eq, inArray, isNull, like, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { API_MESSAGES } from "@/lib/api-messages";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { logAction } from "@/services/admin/audit-service";
import {
  auditLogs,
  inventory,
  inventoryTransactions,
  posPurchaseOrders,
  posPurchaseReceiptItems,
  posPurchaseReceipts,
  products,
  productVariants,
  stores,
  supplierInvoices,
  supplierProducts,
  suppliers,
  warehouses,
} from "@/storage/database/shared/schema";

export interface SupplierActor {
  id?: string | null;
  staffId?: string | null;
}

export interface CreateSupplierInput {
  code?: string | null;
  name: string;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  address?: string | null;
  notes?: string | null;
  is_active?: boolean;
  source_warehouse_id?: string | null;
}

export interface UpdateSupplierInput {
  code?: string;
  name?: string;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  address?: string | null;
  notes?: string | null;
  is_active?: boolean;
}

function cleanOptionalText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  return trimmed || null;
}

function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: string; errno?: number; cause?: { code?: string; errno?: number } };
  return candidate.code === "ER_DUP_ENTRY" || candidate.errno === 1062
    || candidate.cause?.code === "ER_DUP_ENTRY" || candidate.cause?.errno === 1062;
}

function generateSupplierCode(): string {
  return `SUP-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

export async function listSuppliers(filters: {
  search?: string;
  active?: boolean;
  allowedStoreId?: string | null;
} = {}) {
  const conditions = [];
  const search = filters.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(
      or(
        like(suppliers.code, pattern),
        like(suppliers.name, pattern),
        like(suppliers.contact_name, pattern),
        like(suppliers.contact_phone, pattern),
        like(suppliers.contact_email, pattern),
      ),
    );
  }
  if (typeof filters.active === "boolean") {
    conditions.push(eq(suppliers.is_active, filters.active));
  }

  const rows = await db
    .select()
    .from(suppliers)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(suppliers.is_active), suppliers.name);

  if (rows.length === 0) return [];

  const supplierIds = rows.map((row) => row.id);
  const poCountWhere = filters.allowedStoreId
    ? and(
        inArray(posPurchaseOrders.supplier_id, supplierIds),
        eq(posPurchaseOrders.store_id, filters.allowedStoreId),
      )
    : inArray(posPurchaseOrders.supplier_id, supplierIds);
  const poCounts = await db
    .select({
      supplier_id: posPurchaseOrders.supplier_id,
      count: sql<number>`COUNT(*)`,
    })
    .from(posPurchaseOrders)
    .where(poCountWhere)
    .groupBy(posPurchaseOrders.supplier_id);

  const countMap = new Map(poCounts.map((c) => [c.supplier_id, Number(c.count || 0)]));

  const skuCounts = await db
    .select({
      supplier_id: supplierProducts.supplier_id,
      count: sql<number>`COUNT(*)`,
    })
    .from(supplierProducts)
    .where(and(inArray(supplierProducts.supplier_id, supplierIds), eq(supplierProducts.is_active, true)))
    .groupBy(supplierProducts.supplier_id);
  const skuCountMap = new Map(skuCounts.map((c) => [c.supplier_id, Number(c.count || 0)]));

  const varianceCounts = await db
    .select({
      supplier_id: supplierInvoices.supplier_id,
      count: sql<number>`COUNT(*)`,
    })
    .from(supplierInvoices)
    .where(and(inArray(supplierInvoices.supplier_id, supplierIds), eq(supplierInvoices.status, "pending_review")))
    .groupBy(supplierInvoices.supplier_id);
  const varianceCountMap = new Map(varianceCounts.map((c) => [c.supplier_id, Number(c.count || 0)]));

  return rows.map((row) => ({
    ...row,
    purchase_order_count: countMap.get(row.id) ?? 0,
    active_sku_count: skuCountMap.get(row.id) ?? 0,
    pending_variance_count: varianceCountMap.get(row.id) ?? 0,
  }));
}

export async function getSupplierDetail(id: string, allowedStoreId: string | null = null) {
  const [supplier] = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
  if (!supplier) return null;

  const poWhere = allowedStoreId
    ? and(eq(posPurchaseOrders.supplier_id, id), eq(posPurchaseOrders.store_id, allowedStoreId))
    : eq(posPurchaseOrders.supplier_id, id);
  const purchaseOrders = await db
    .select({
      id: posPurchaseOrders.id,
      number: posPurchaseOrders.number,
      supplier: posPurchaseOrders.supplier,
      supplier_id: posPurchaseOrders.supplier_id,
      store_id: posPurchaseOrders.store_id,
      location_id: posPurchaseOrders.location_id,
      status: posPurchaseOrders.status,
      expected_arrival_at: posPurchaseOrders.expected_arrival_at,
      confirmed_at: posPurchaseOrders.confirmed_at,
      created_at: posPurchaseOrders.created_at,
      received_at: posPurchaseOrders.received_at,
    })
    .from(posPurchaseOrders)
    .where(poWhere)
    .orderBy(desc(posPurchaseOrders.created_at));

  const refIds = supplier.source_warehouse_id ? [supplier.id, supplier.source_warehouse_id] : [supplier.id];
  const restockConditions = [
    eq(inventoryTransactions.reference_type, "supplier"),
    inArray(inventoryTransactions.reference_id, refIds),
  ];
  if (allowedStoreId) {
    restockConditions.push(eq(inventoryTransactions.store_id, allowedStoreId));
  }
  const restockTransactions = await db
    .select({
      id: inventoryTransactions.id,
      product_id: inventoryTransactions.product_id,
      variant_id: inventoryTransactions.variant_id,
      quantity: inventoryTransactions.quantity,
      before_stock: inventoryTransactions.before_stock,
      after_stock: inventoryTransactions.after_stock,
      note: inventoryTransactions.note,
      created_at: inventoryTransactions.created_at,
      product_title: products.title,
      variant_title: productVariants.title,
      variant_sku: productVariants.sku,
      warehouse_name: warehouses.name,
      store_name: stores.name,
    })
    .from(inventoryTransactions)
    .leftJoin(products, eq(inventoryTransactions.product_id, products.id))
    .leftJoin(productVariants, eq(inventoryTransactions.variant_id, productVariants.id))
    .leftJoin(warehouses, eq(inventoryTransactions.warehouse_id, warehouses.id))
    .leftJoin(stores, eq(inventoryTransactions.store_id, stores.id))
    .where(and(...restockConditions))
    .orderBy(desc(inventoryTransactions.created_at))
    .limit(50);

  // Scorecard metrics from POs, receipts, and invoices
  const poIds = purchaseOrders.map((po) => po.id);
  let totalAcceptedQty = 0;
  let totalRejectedQty = 0;
  let pendingVarianceInvoices = 0;

  if (poIds.length > 0) {
    const [receiptAgg] = await db
      .select({
        accepted: sql<number>`COALESCE(SUM(${posPurchaseReceiptItems.accepted_qty}), 0)`,
        rejected: sql<number>`COALESCE(SUM(${posPurchaseReceiptItems.rejected_qty}), 0)`,
      })
      .from(posPurchaseReceiptItems)
      .innerJoin(posPurchaseReceipts, eq(posPurchaseReceiptItems.receipt_id, posPurchaseReceipts.id))
      .where(inArray(posPurchaseReceipts.purchase_order_id, poIds));
    totalAcceptedQty = Number(receiptAgg?.accepted || 0);
    totalRejectedQty = Number(receiptAgg?.rejected || 0);

    const [invAgg] = await db
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(supplierInvoices)
      .where(and(inArray(supplierInvoices.purchase_order_id, poIds), eq(supplierInvoices.status, "pending_review")));
    pendingVarianceInvoices = Number(invAgg?.cnt || 0);
  }

  let completedPos = 0;
  let openPos = 0;
  let cancelledPos = 0;
  let etaEvaluated = 0;
  let onTimeCount = 0;
  let leadDaysSum = 0;
  let leadDaysCount = 0;

  for (const po of purchaseOrders) {
    if (po.status === "received") completedPos += 1;
    else if (po.status === "cancelled") cancelledPos += 1;
    else openPos += 1;

    if (po.received_at) {
      const receivedTs = new Date(po.received_at).getTime();
      if (po.expected_arrival_at) {
        const etaTs = new Date(po.expected_arrival_at).getTime();
        if (Number.isFinite(receivedTs) && Number.isFinite(etaTs)) {
          etaEvaluated += 1;
          if (receivedTs <= etaTs + 86_400_000) onTimeCount += 1;
        }
      }
      const startDate = po.confirmed_at || po.created_at;
      if (startDate) {
        const startTs = new Date(startDate).getTime();
        if (Number.isFinite(receivedTs) && Number.isFinite(startTs) && receivedTs >= startTs) {
          leadDaysSum += (receivedTs - startTs) / 86_400_000;
          leadDaysCount += 1;
        }
      }
    }
  }

  const totalInspected = totalAcceptedQty + totalRejectedQty;
  const scorecard = {
    total_pos: purchaseOrders.length,
    completed_pos: completedPos,
    open_pos: openPos,
    cancelled_pos: cancelledPos,
    on_time_rate: etaEvaluated > 0 ? Math.round((onTimeCount / etaEvaluated) * 1000) / 10 : null,
    eta_evaluated_count: etaEvaluated,
    avg_lead_days: leadDaysCount > 0 ? Math.round((leadDaysSum / leadDaysCount) * 10) / 10 : null,
    total_accepted_qty: totalAcceptedQty,
    total_rejected_qty: totalRejectedQty,
    rejection_rate: totalInspected > 0 ? Math.round((totalRejectedQty / totalInspected) * 1000) / 10 : null,
    pending_variance_invoices: pendingVarianceInvoices,
  };

  const rawAuditHistory = await db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.entity_type, "supplier"), eq(auditLogs.entity_id, id)))
    .orderBy(desc(auditLogs.created_at))
    .limit(50);

  const allowedPoIds = new Set(purchaseOrders.map((po) => po.id));
  const auditHistory = allowedStoreId
    ? rawAuditHistory.filter((log) => {
        const details =
          log.details && typeof log.details === "object"
            ? (log.details as Record<string, unknown>)
            : null;
        const poId = typeof details?.purchase_order_id === "string" ? details.purchase_order_id : null;
        if (poId) return allowedPoIds.has(poId);
        if (typeof log.action === "string" && log.action.startsWith("supplier_invoice.")) {
          return false;
        }
        return true;
      })
    : rawAuditHistory;

  return {
    supplier,
    scorecard,
    purchaseOrders,
    restockTransactions,
    auditHistory,
  };
}

export async function createSupplier(input: CreateSupplierInput, actor: SupplierActor = {}) {
  const name = cleanOptionalText(input.name);
  if (!name) {
    throw new ValidationError(API_MESSAGES.supplierNameRequired);
  }
  const code = cleanOptionalText(input.code) || generateSupplierCode();
  const id = randomUUID();

  try {
    return await db.transaction(async (tx) => {
      await tx.insert(suppliers).values({
        id,
        code,
        name,
        contact_name: cleanOptionalText(input.contact_name),
        contact_phone: cleanOptionalText(input.contact_phone),
        contact_email: cleanOptionalText(input.contact_email),
        address: cleanOptionalText(input.address),
        notes: cleanOptionalText(input.notes),
        is_active: input.is_active ?? true,
        source_warehouse_id: cleanOptionalText(input.source_warehouse_id),
      });

      const [created] = await tx.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
      await logAction(
        {
          userId: actor.staffId || actor.id || null,
          action: "supplier.create",
          entityType: "supplier",
          entityId: id,
          details: { code: created.code, name: created.name, is_active: created.is_active },
        },
        tx,
      );
      return created;
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new ConflictError(API_MESSAGES.supplierCodeExists, "SUPPLIER_DUPLICATE");
    }
    throw err;
  }
}

export async function updateSupplier(id: string, input: UpdateSupplierInput, actor: SupplierActor = {}) {
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(suppliers).where(eq(suppliers.id, id)).for("update").limit(1);
      if (!existing) {
        throw new NotFoundError(API_MESSAGES.supplierNotFound);
      }

      const updates: Partial<typeof suppliers.$inferInsert> = {
        updated_at: new Date(),
      };
      const changes: Array<{ field: string; before: unknown; after: unknown }> = [];

      if (input.name !== undefined) {
        const nextName = cleanOptionalText(input.name);
        if (!nextName) throw new ValidationError(API_MESSAGES.supplierNameRequired);
        if (nextName !== existing.name) {
          updates.name = nextName;
          changes.push({ field: "name", before: existing.name, after: nextName });
        }
      }
      if (input.code !== undefined) {
        const nextCode = cleanOptionalText(input.code);
        if (!nextCode) throw new ValidationError(API_MESSAGES.supplierCodeExists);
        if (nextCode !== existing.code) {
          updates.code = nextCode;
          changes.push({ field: "code", before: existing.code, after: nextCode });
        }
      }
      if (input.contact_name !== undefined) {
        const v = cleanOptionalText(input.contact_name);
        if (v !== existing.contact_name) {
          updates.contact_name = v;
          changes.push({ field: "contact_name", before: existing.contact_name, after: v });
        }
      }
      if (input.contact_phone !== undefined) {
        const v = cleanOptionalText(input.contact_phone);
        if (v !== existing.contact_phone) {
          updates.contact_phone = v;
          changes.push({ field: "contact_phone", before: existing.contact_phone, after: v });
        }
      }
      if (input.contact_email !== undefined) {
        const v = cleanOptionalText(input.contact_email);
        if (v !== existing.contact_email) {
          updates.contact_email = v;
          changes.push({ field: "contact_email", before: existing.contact_email, after: v });
        }
      }
      if (input.address !== undefined) {
        const v = cleanOptionalText(input.address);
        if (v !== existing.address) {
          updates.address = v;
          changes.push({ field: "address", before: existing.address, after: v });
        }
      }
      if (input.notes !== undefined) {
        const v = cleanOptionalText(input.notes);
        if (v !== existing.notes) {
          updates.notes = v;
          changes.push({ field: "notes", before: existing.notes, after: v });
        }
      }
      if (input.is_active !== undefined && Boolean(input.is_active) !== Boolean(existing.is_active)) {
        updates.is_active = Boolean(input.is_active);
        changes.push({ field: "is_active", before: existing.is_active, after: Boolean(input.is_active) });
      }

      if (changes.length > 0) {
        await tx.update(suppliers).set(updates).where(eq(suppliers.id, id));
        if (existing.source_warehouse_id && updates.is_active !== undefined) {
          await tx
            .update(warehouses)
            .set({ is_active: updates.is_active })
            .where(and(eq(warehouses.id, existing.source_warehouse_id), eq(warehouses.type, "supplier")));
        }
        await logAction(
          {
            userId: actor.staffId || actor.id || null,
            action: updates.is_active !== undefined ? "supplier.status_change" : "supplier.update",
            entityType: "supplier",
            entityId: id,
            details: { code: updates.code ?? existing.code, changes },
          },
          tx,
        );
      }

      const [updated] = await tx.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
      return updated;
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new ConflictError(API_MESSAGES.supplierCodeExists, "SUPPLIER_DUPLICATE");
    }
    throw err;
  }
}

export async function requireActiveSupplier(supplierIdOrSourceWarehouseId: string) {
  const [supplier] = await db
    .select()
    .from(suppliers)
    .where(or(eq(suppliers.id, supplierIdOrSourceWarehouseId), eq(suppliers.source_warehouse_id, supplierIdOrSourceWarehouseId)))
    .limit(1);

  if (!supplier) {
    throw new NotFoundError(API_MESSAGES.supplierNotFound);
  }
  if (!supplier.is_active) {
    throw new ValidationError(API_MESSAGES.supplierInactive);
  }
  return supplier;
}

/**
 * Idempotently creates a distinct supplier profile for each legacy `warehouses` row
 * with `type = 'supplier'` that is not yet mapped via `source_warehouse_id`.
 * Same-name legacy rows are never merged silently.
 */
export async function syncLegacySupplierWarehouses() {
  const legacyRows = await db.select().from(warehouses).where(eq(warehouses.type, "supplier"));
  let inserted = 0;

  for (const row of legacyRows) {
    const [existing] = await db
      .select({ id: suppliers.id })
      .from(suppliers)
      .where(eq(suppliers.source_warehouse_id, row.id))
      .limit(1);
    if (existing) continue;

    const code = `SUP-WH-${row.id.replace(/-/g, "").slice(0, 12).toUpperCase()}`;
    await db.insert(suppliers).values({
      id: randomUUID(),
      code,
      name: row.name,
      address: row.location ?? null,
      is_active: row.is_active,
      source_warehouse_id: row.id,
      created_at: row.created_at,
    });
    inserted++;
  }

  return { checked: legacyRows.length, inserted };
}

export async function listLegacyRecordsForMatching() {
  const [unlinkedPurchaseOrders, allSuppliers, allWarehouses, mappedWarehouses, storeRows, invCounts] = await Promise.all([
    db
      .select({
        id: posPurchaseOrders.id,
        number: posPurchaseOrders.number,
        supplier: posPurchaseOrders.supplier,
        status: posPurchaseOrders.status,
        store_id: posPurchaseOrders.store_id,
        created_at: posPurchaseOrders.created_at,
      })
      .from(posPurchaseOrders)
      .where(isNull(posPurchaseOrders.supplier_id))
      .orderBy(desc(posPurchaseOrders.created_at)),
    db.select({ id: suppliers.id, code: suppliers.code, name: suppliers.name, is_active: suppliers.is_active }).from(suppliers),
    db.select().from(warehouses),
    db.select({ source_warehouse_id: suppliers.source_warehouse_id }).from(suppliers),
    db.select({ warehouse_id: stores.warehouse_id }).from(stores),
    db
      .select({
        warehouse_id: inventory.warehouse_id,
        count: sql<number>`COUNT(*)`,
      })
      .from(inventory)
      .groupBy(inventory.warehouse_id),
  ]);

  const mappedSet = new Set(mappedWarehouses.map((m) => m.source_warehouse_id).filter(Boolean));
  const storeWarehouseSet = new Set(storeRows.map((s) => s.warehouse_id).filter(Boolean));
  const invCountMap = new Map(invCounts.map((r) => [r.warehouse_id, Number(r.count || 0)]));

  const candidateWarehouses = allWarehouses
    .filter((w) => !mappedSet.has(w.id))
    .map((w) => ({
      ...w,
      linked_to_store: storeWarehouseSet.has(w.id),
      inventory_row_count: invCountMap.get(w.id) ?? 0,
      name_candidates: allSuppliers.filter(
        (s) => s.name.trim().toLowerCase() === w.name.trim().toLowerCase(),
      ),
    }));

  const ordersWithCandidates = unlinkedPurchaseOrders.map((po) => ({
    ...po,
    name_candidates: allSuppliers.filter(
      (s) => s.name.trim().toLowerCase() === po.supplier.trim().toLowerCase(),
    ),
  }));

  return {
    unlinkedPurchaseOrders: ordersWithCandidates,
    candidateWarehouses,
    suppliers: allSuppliers,
  };
}

export async function matchLegacyPurchaseOrder(
  params: { purchaseOrderId: string; supplierId: string },
  actor: SupplierActor = {},
) {
  return db.transaction(async (tx) => {
    const [po] = await tx
      .select()
      .from(posPurchaseOrders)
      .where(eq(posPurchaseOrders.id, params.purchaseOrderId))
      .for("update")
      .limit(1);
    if (!po) throw new NotFoundError("Purchase order not found");

    const [supplier] = await tx
      .select()
      .from(suppliers)
      .where(eq(suppliers.id, params.supplierId))
      .limit(1);
    if (!supplier) throw new NotFoundError(API_MESSAGES.supplierNotFound);

    await tx
      .update(posPurchaseOrders)
      .set({ supplier_id: supplier.id })
      .where(eq(posPurchaseOrders.id, po.id));

    await logAction(
      {
        userId: actor.staffId || actor.id || null,
        action: "supplier.legacy_po_matched",
        entityType: "supplier",
        entityId: supplier.id,
        details: {
          purchase_order_id: po.id,
          purchase_order_number: po.number,
          preserved_po_supplier_name: po.supplier,
          matched_supplier_code: supplier.code,
          matched_supplier_name: supplier.name,
        },
      },
      tx,
    );

    return { purchaseOrderId: po.id, supplierId: supplier.id, preservedSupplierName: po.supplier };
  });
}

export async function matchLegacyWarehouse(
  params: {
    warehouseId: string;
    supplierId?: string;
    createNew?: boolean;
    supplierName?: string;
    supplierCode?: string;
  },
  actor: SupplierActor = {},
) {
  return db.transaction(async (tx) => {
    const [warehouse] = await tx
      .select()
      .from(warehouses)
      .where(eq(warehouses.id, params.warehouseId))
      .for("update")
      .limit(1);
    if (!warehouse) throw new NotFoundError(API_MESSAGES.warehouseNotFound);

    const [alreadyMapped] = await tx
      .select({ id: suppliers.id })
      .from(suppliers)
      .where(eq(suppliers.source_warehouse_id, warehouse.id))
      .limit(1);
    if (alreadyMapped) {
      throw new ConflictError(API_MESSAGES.supplierLegacyConflict, "WAREHOUSE_ALREADY_MAPPED");
    }

    const [storeRef] = await tx
      .select({ id: stores.id })
      .from(stores)
      .where(eq(stores.warehouse_id, warehouse.id))
      .limit(1);
    const [invRef] = await tx
      .select({ id: inventory.id })
      .from(inventory)
      .where(eq(inventory.warehouse_id, warehouse.id))
      .limit(1);
    if (storeRef || invRef) {
      throw new ValidationError(API_MESSAGES.warehouseInUseCannotConvert);
    }

    let targetSupplierId = params.supplierId;
    if (params.createNew || !targetSupplierId) {
      const createdId = randomUUID();
      const code = cleanOptionalText(params.supplierCode) || `SUP-WH-${warehouse.id.replace(/-/g, "").slice(0, 12).toUpperCase()}`;
      const name = cleanOptionalText(params.supplierName) || warehouse.name;
      await tx.insert(suppliers).values({
        id: createdId,
        code,
        name,
        address: warehouse.location ?? null,
        is_active: warehouse.is_active,
        source_warehouse_id: warehouse.id,
      });
      targetSupplierId = createdId;
    } else {
      const [existingSupplier] = await tx
        .select()
        .from(suppliers)
        .where(eq(suppliers.id, targetSupplierId))
        .for("update")
        .limit(1);
      if (!existingSupplier) throw new NotFoundError(API_MESSAGES.supplierNotFound);
      if (existingSupplier.source_warehouse_id && existingSupplier.source_warehouse_id !== warehouse.id) {
        throw new ConflictError(API_MESSAGES.supplierLegacyConflict, "SUPPLIER_ALREADY_MAPPED");
      }
      await tx
        .update(suppliers)
        .set({ source_warehouse_id: warehouse.id, updated_at: new Date() })
        .where(eq(suppliers.id, existingSupplier.id));
    }

    await tx
      .update(warehouses)
      .set({ type: "supplier" })
      .where(eq(warehouses.id, warehouse.id));

    await logAction(
      {
        userId: actor.staffId || actor.id || null,
        action: "supplier.legacy_warehouse_matched",
        entityType: "supplier",
        entityId: targetSupplierId,
        details: {
          warehouse_id: warehouse.id,
          warehouse_name: warehouse.name,
          previous_type: warehouse.type,
        },
      },
      tx,
    );

    return { warehouseId: warehouse.id, supplierId: targetSupplierId };
  });
}
