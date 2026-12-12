import { db } from "@/lib/db";
import {
  adminTasks,
  inventory,
  staff,
  posPurchaseOrders,
  stores,
  supplierProducts,
  suppliers,
  warehouses,
} from "@/storage/database/shared/schema";
import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { API_MESSAGES, TIMELINE_MESSAGES } from "@/lib/api-messages";
import { logAction } from "@/services/admin/audit-service";
import { createWebPurchaseOrder } from "@/services/admin/purchase-order-service";

export type AdminTaskType =
  | "missing_info"
  | "low_stock"
  | "overdue_po"
  | "receipt_variance"
  /** An offline POS sale took more units than stock showed; a manager reconciles it. */
  | "inventory_shortfall";

export type AdminTaskStatus = "open" | "in_progress" | "resolved";
export type AdminTaskPriority = "low" | "normal" | "high" | "urgent";

const VALID_TASK_STATUSES = new Set<AdminTaskStatus>(["open", "in_progress", "resolved"]);
const VALID_TASK_PRIORITIES = new Set<AdminTaskPriority>(["low", "normal", "high", "urgent"]);

type DbExecutor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface UpsertTaskInput {
  task_type: AdminTaskType;
  source_type: string;
  source_id: string;
  title: string;
  details?: Record<string, unknown> | null;
  store_id?: string | null;
  warehouse_id?: string | null;
  priority?: AdminTaskPriority;
  dedupe_suffix?: string | null;
}

export function buildTaskDedupeKey(input: {
  task_type: string;
  source_type: string;
  source_id: string;
  dedupe_suffix?: string | null;
}) {
  return [
    input.task_type,
    input.source_type,
    input.source_id,
    ...(input.dedupe_suffix ? [input.dedupe_suffix] : []),
  ].join(":");
}

/**
 * Condition-driven task types: sync auto-resolves them when the condition clears and
 * must reopen them when it recurs.
 */
const RECURRING_TASK_TYPES = new Set<AdminTaskType>(["missing_info", "low_stock", "overdue_po"]);

/**
 * Inserts or updates an operational exception task without clobbering manual assignment/progress.
 */
export async function upsertOpenAdminTask(executor: DbExecutor, input: UpsertTaskInput) {
  const dedupeKey = buildTaskDedupeKey(input);
  const now = new Date();
  // A resolved row with resolved_by NULL means "condition cleared" (auto-resolved, or a manual
  // resolution whose condition later cleared). If the condition is reported again, reopen it.
  // MySQL evaluates ON DUPLICATE KEY UPDATE assignments left to right, so status must come last.
  const reopenable = sql`(${adminTasks.status} = 'resolved' AND ${adminTasks.resolved_by} IS NULL)`;
  const reopenSet = RECURRING_TASK_TYPES.has(input.task_type)
    ? {
        resolved_at: sql`IF(${reopenable}, NULL, ${adminTasks.resolved_at})`,
        resolution_note: sql`IF(${reopenable}, NULL, ${adminTasks.resolution_note})`,
        status: sql`IF(${reopenable}, 'open', ${adminTasks.status})`,
      }
    : {};
  await executor
    .insert(adminTasks)
    .values({
      id: randomUUID(),
      task_type: input.task_type,
      source_type: input.source_type,
      source_id: input.source_id,
      dedupe_key: dedupeKey,
      title: input.title.slice(0, 255),
      details: input.details ?? null,
      store_id: input.store_id ?? null,
      warehouse_id: input.warehouse_id ?? null,
      priority: input.priority ?? "normal",
      status: "open",
      updated_at: now,
    })
    .onDuplicateKeyUpdate({
      set: {
        title: input.title.slice(0, 255),
        details: input.details ?? null,
        store_id: input.store_id ?? null,
        warehouse_id: input.warehouse_id ?? null,
        updated_at: now,
        ...reopenSet,
      },
    });
  return dedupeKey;
}

/**
 * Idempotently scans unresolved operational issues across products, inventory, POs, and receipts.
 */
export async function syncOpenAdminTasks() {
  const activeDedupeKeysByAutoType: Record<"missing_info" | "low_stock" | "overdue_po", Set<string>> = {
    missing_info: new Set(),
    low_stock: new Set(),
    overdue_po: new Set(),
  };

  // 1. Missing info on non-archived products (PT, SEO, cost, media)
  const [productMissingRows] = await db.$client.execute(
    `SELECT p.id, p.title, p.type, p.publish_status, p.title_pt, p.description_pt,
            p.meta_title, p.meta_description, p.cost_price, p.image_key,
            (SELECT COUNT(*) FROM product_images pi WHERE pi.product_id = p.id) AS gallery_count,
            (SELECT COUNT(*) FROM product_variants pv WHERE pv.product_id = p.id) AS variant_count,
            (SELECT COUNT(*) FROM product_variants pv2 WHERE pv2.product_id = p.id AND COALESCE(pv2.cost, p.cost_price, 0) <= 0) AS missing_variant_cost_count
     FROM products p
     WHERE COALESCE(p.publish_status, 'published') != 'archived'`,
  );

  for (const row of (productMissingRows as Array<Record<string, unknown>>) || []) {
    const missing: string[] = [];
    if (!String(row.title_pt ?? "").trim() || !String(row.description_pt ?? "").trim()) {
      missing.push("PT");
    }
    if (!String(row.meta_title ?? "").trim() || !String(row.meta_description ?? "").trim()) {
      missing.push("SEO");
    }
    const variantCount = Number(row.variant_count || 0);
    const missingVarCost = Number(row.missing_variant_cost_count || 0);
    if (variantCount > 0 ? missingVarCost > 0 : Number(row.cost_price || 0) <= 0) {
      missing.push("Cost");
    }
    if (!String(row.image_key ?? "").trim() && Number(row.gallery_count || 0) <= 0) {
      missing.push("Media");
    }
    if (missing.length === 0) continue;

    const id = String(row.id);
    const key = await upsertOpenAdminTask(db, {
      task_type: "missing_info",
      source_type: "product",
      source_id: id,
      title: TIMELINE_MESSAGES.missingCatalogTaskTitle(missing, String(row.title || id)),
      priority: missing.includes("Cost") ? "high" : "normal",
      details: {
        product_id: id,
        product_title: String(row.title || ""),
        missing_fields: missing,
        link: `/admin/products?edit=${encodeURIComponent(id)}`,
      },
    });
    activeDedupeKeysByAutoType.missing_info.add(key);
  }

  // 2. Low stock inventory rows
  const [lowStockRows] = await db.$client.execute(
    `SELECT inv.id, inv.product_id, inv.variant_id, inv.store_id, inv.warehouse_id,
            inv.stock, inv.low_stock_threshold,
            p.title AS product_title, pv.title AS variant_title, pv.sku AS variant_sku,
            w.name AS warehouse_name, s.name AS store_name
     FROM inventory inv
     INNER JOIN products p ON p.id = inv.product_id
     LEFT JOIN product_variants pv ON pv.id = inv.variant_id
     LEFT JOIN warehouses w ON w.id = inv.warehouse_id
     LEFT JOIN stores s ON s.id = inv.store_id
     WHERE p.type = 'physical'
       AND COALESCE(p.publish_status, 'published') != 'archived'
       AND inv.stock <= inv.low_stock_threshold`,
  );

  for (const row of (lowStockRows as Array<Record<string, unknown>>) || []) {
    const invId = String(row.id);
    const locName = String(row.warehouse_name || row.store_name || "Unassigned location");
    const skuLabel = row.variant_sku ? ` [${String(row.variant_sku)}]` : "";
    const stockNum = Number(row.stock || 0);
    const key = await upsertOpenAdminTask(db, {
      task_type: "low_stock",
      source_type: "inventory",
      source_id: invId,
      store_id: row.store_id ? String(row.store_id) : null,
      warehouse_id: row.warehouse_id ? String(row.warehouse_id) : null,
      title: TIMELINE_MESSAGES.lowStockTaskTitle(
        stockNum,
        Number(row.low_stock_threshold || 0),
        String(row.product_title || ""),
        skuLabel,
        locName,
      ),
      priority: stockNum <= 0 ? "urgent" : "high",
      details: {
        inventory_id: invId,
        product_id: String(row.product_id),
        variant_id: row.variant_id ? String(row.variant_id) : null,
        sku: row.variant_sku ? String(row.variant_sku) : null,
        stock: stockNum,
        low_stock_threshold: Number(row.low_stock_threshold || 0),
        location_name: locName,
        link: `/admin/inventory?view=low_stock`,
      },
    });
    activeDedupeKeysByAutoType.low_stock.add(key);
  }

  // 3. Overdue purchase orders
  const [overduePoRows] = await db.$client.execute(
    `SELECT po.id, po.number AS po_number, po.supplier_id, po.store_id, po.location_id AS warehouse_id,
            po.expected_arrival_at, po.status, sup.name AS supplier_name
     FROM pos_purchase_orders po
     LEFT JOIN suppliers sup ON sup.id = po.supplier_id
     WHERE po.status IN ('ordered', 'partially_received')
       AND po.expected_arrival_at IS NOT NULL
       AND po.expected_arrival_at < NOW()`,
  );

  for (const row of (overduePoRows as Array<Record<string, unknown>>) || []) {
    const poId = String(row.id);
    const poNumber = String(row.po_number || poId);
    const key = await upsertOpenAdminTask(db, {
      task_type: "overdue_po",
      source_type: "purchase_order",
      source_id: poId,
      store_id: row.store_id ? String(row.store_id) : null,
      warehouse_id: row.warehouse_id ? String(row.warehouse_id) : null,
      title: TIMELINE_MESSAGES.overduePoTaskTitle(poNumber, String(row.supplier_name || "Supplier")),
      priority: "high",
      details: {
        po_id: poId,
        po_number: poNumber,
        supplier_id: String(row.supplier_id || ""),
        supplier_name: row.supplier_name ? String(row.supplier_name) : null,
        expected_arrival_at: row.expected_arrival_at,
        link: `/admin/purchase-orders/${poId}`,
      },
    });
    activeDedupeKeysByAutoType.overdue_po.add(key);
  }

  // 4. Receipt batches with damaged/rejected items
  const [damagedReceiptRows] = await db.$client.execute(
    `SELECT r.id AS receipt_id, r.receipt_number, r.purchase_order_id, r.warehouse_id,
            po.number AS po_number, po.supplier_id, po.store_id,
            SUM(ri.rejected_qty) AS total_rejected
     FROM pos_purchase_receipts r
     INNER JOIN pos_purchase_receipt_items ri ON ri.receipt_id = r.id
     INNER JOIN pos_purchase_orders po ON po.id = r.purchase_order_id
     GROUP BY r.id, r.receipt_number, r.purchase_order_id, r.warehouse_id, po.number, po.supplier_id, po.store_id
     HAVING total_rejected > 0`,
  );

  for (const row of (damagedReceiptRows as Array<Record<string, unknown>>) || []) {
    const receiptId = String(row.receipt_id);
    const rejectedTotal = Number(row.total_rejected || 0);
    await upsertOpenAdminTask(db, {
      task_type: "receipt_variance",
      source_type: "purchase_receipt",
      source_id: receiptId,
      store_id: row.store_id ? String(row.store_id) : null,
      warehouse_id: row.warehouse_id ? String(row.warehouse_id) : null,
      title: TIMELINE_MESSAGES.receiptVarianceTaskTitle(
        String(row.receipt_number || receiptId),
        rejectedTotal,
        String(row.po_number || ""),
      ),
      priority: "high",
      details: {
        receipt_id: receiptId,
        receipt_number: String(row.receipt_number || ""),
        purchase_order_id: String(row.purchase_order_id || ""),
        po_number: String(row.po_number || ""),
        supplier_id: String(row.supplier_id || ""),
        rejected_qty: rejectedTotal,
        link: `/admin/purchase-orders/${String(row.purchase_order_id || "")}`,
      },
    });
  }

  // Auto-resolve dynamic issues whose condition has cleared.
  for (const autoType of ["missing_info", "low_stock", "overdue_po"] as const) {
    const activeKeys = activeDedupeKeysByAutoType[autoType];
    const openRows = await db
      .select({ id: adminTasks.id, dedupe_key: adminTasks.dedupe_key })
      .from(adminTasks)
      .where(
        and(
          eq(adminTasks.task_type, autoType),
          inArray(adminTasks.status, ["open", "in_progress"]),
        ),
      );
    const clearedIds = openRows
      .filter((r) => !activeKeys.has(r.dedupe_key))
      .map((r) => r.id);
    if (clearedIds.length > 0) {
      await db
        .update(adminTasks)
        .set({
          status: "resolved",
          resolved_at: new Date(),
          resolution_note: "Auto-resolved: underlying condition cleared",
          updated_at: new Date(),
        })
        .where(inArray(adminTasks.id, clearedIds));
    }

    // Manually resolved tasks whose condition has now cleared become reopenable when it recurs.
    // The manual resolver stays in the audit log (admin_task_update).
    const manuallyResolvedRows = await db
      .select({ id: adminTasks.id, dedupe_key: adminTasks.dedupe_key })
      .from(adminTasks)
      .where(
        and(
          eq(adminTasks.task_type, autoType),
          eq(adminTasks.status, "resolved"),
          sql`${adminTasks.resolved_by} IS NOT NULL`,
        ),
      );
    const releasedIds = manuallyResolvedRows
      .filter((r) => !activeKeys.has(r.dedupe_key))
      .map((r) => r.id);
    if (releasedIds.length > 0) {
      await db
        .update(adminTasks)
        .set({ resolved_by: null, updated_at: new Date() })
        .where(inArray(adminTasks.id, releasedIds));
    }
  }
}

export function assertTaskStoreScope(
  task: { store_id?: string | null; task_type?: string | null },
  allowedStoreId?: string | null,
) {
  if (!allowedStoreId) return;
  if (task.store_id === allowedStoreId) return;
  if (task.store_id == null && task.task_type === "missing_info") return;
  throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
}

export function selectBestEffectiveQuoteForLowStock<
  T extends {
    variant_id?: string | null;
    is_active: boolean;
    is_preferred: boolean;
    effective_from: Date | string;
    unit_price: string | number;
    pack_size?: number | null;
  },
>(quotes: T[], variantId: string | null | undefined, nowMs: number = Date.now()): T | null {
  const effective = quotes
    .filter((q) => {
      if (!q.is_active) return false;
      if (variantId && q.variant_id && q.variant_id !== variantId) return false;
      const effMs = new Date(q.effective_from).getTime();
      if (Number.isFinite(effMs) && effMs > nowMs) return false;
      return true;
    })
    .sort((a, b) => {
      if (Boolean(a.is_preferred) !== Boolean(b.is_preferred)) {
        return a.is_preferred ? -1 : 1;
      }
      const baseA = Number(a.unit_price) / Math.max(1, Number(a.pack_size || 1));
      const baseB = Number(b.unit_price) / Math.max(1, Number(b.pack_size || 1));
      return baseA - baseB;
    });
  return effective[0] ?? null;
}

export async function listAdminTasks(filters: {
  status?: string;
  task_type?: string;
  assignee_staff_id?: string;
  sync?: boolean;
  page?: number;
  pageSize?: number;
  allowedStoreId?: string | null;
} = {}) {
  const { IS_DEMO_MODE } = await import("@/config/constants");
  if (IS_DEMO_MODE) {
    return {
      data: [],
      total: 0,
      page: filters.page || 1,
      pageSize: filters.pageSize || 50,
    };
  }
  if (filters.sync !== false) {
    await syncOpenAdminTasks();
  }

  const page = filters.page && filters.page > 0 ? Math.floor(filters.page) : 1;
  const pageSize = filters.pageSize && filters.pageSize > 0 ? Math.min(100, Math.floor(filters.pageSize)) : 50;
  const offset = (page - 1) * pageSize;

  const scopeCondition = filters.allowedStoreId
    ? or(
        eq(adminTasks.store_id, filters.allowedStoreId),
        and(isNull(adminTasks.store_id), eq(adminTasks.task_type, "missing_info")),
      )
    : undefined;

  const conditions = [];
  if (scopeCondition) {
    conditions.push(scopeCondition);
  }
  if (filters.status && filters.status !== "all") {
    conditions.push(eq(adminTasks.status, filters.status));
  }
  if (filters.task_type && filters.task_type !== "all") {
    conditions.push(eq(adminTasks.task_type, filters.task_type));
  }
  if (filters.assignee_staff_id && filters.assignee_staff_id !== "all") {
    conditions.push(eq(adminTasks.assignee_staff_id, filters.assignee_staff_id));
  }
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const staffWhere = filters.allowedStoreId
    ? and(
        eq(staff.is_active, true),
        or(eq(staff.store_id, filters.allowedStoreId), isNull(staff.store_id)),
      )
    : eq(staff.is_active, true);

  const [rows, countRows, statusRows, staffRows] = await Promise.all([
    db
      .select({
        task: adminTasks,
        assignee_name: staff.name,
        assignee_email: staff.email,
        warehouse_name: warehouses.name,
        store_name: stores.name,
      })
      .from(adminTasks)
      .leftJoin(staff, eq(adminTasks.assignee_staff_id, staff.id))
      .leftJoin(warehouses, eq(adminTasks.warehouse_id, warehouses.id))
      .leftJoin(stores, eq(adminTasks.store_id, stores.id))
      .where(whereClause)
      .orderBy(desc(adminTasks.updated_at), desc(adminTasks.created_at))
      .limit(pageSize)
      .offset(offset),
    db
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(adminTasks)
      .where(whereClause),
    db
      .select({ status: adminTasks.status, cnt: sql<number>`COUNT(*)` })
      .from(adminTasks)
      .where(scopeCondition)
      .groupBy(adminTasks.status),
    db
      .select({ id: staff.id, name: staff.name, email: staff.email, role: staff.role })
      .from(staff)
      .where(staffWhere),
  ]);

  const counts = { open: 0, in_progress: 0, resolved: 0 };
  for (const s of statusRows) {
    if (s.status === "open" || s.status === "in_progress" || s.status === "resolved") {
      counts[s.status] = Number(s.cnt || 0);
    }
  }

  return {
    data: rows.map((r) => ({
      ...r.task,
      assignee_name: r.assignee_name ?? null,
      assignee_email: r.assignee_email ?? null,
      warehouse_name: r.warehouse_name ?? null,
      store_name: r.store_name ?? null,
    })),
    total: Number(countRows[0]?.cnt || 0),
    page,
    pageSize,
    counts,
    staff_options: staffRows,
  };
}

export async function updateAdminTask(
  taskId: string,
  input: {
    assignee_staff_id?: string | null;
    due_at?: string | Date | null;
    priority?: string;
    status?: string;
    resolution_note?: string | null;
  },
  actor: { userId?: string | null; staffId?: string | null; ipAddress?: string | null; allowedStoreId?: string | null },
) {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(adminTasks)
      .where(eq(adminTasks.id, taskId))
      .for("update")
      .limit(1);
    if (!current) {
      throw new NotFoundError("Task not found");
    }
    assertTaskStoreScope(current, actor.allowedStoreId);

    const nextSet: Partial<typeof adminTasks.$inferInsert> = {
      updated_at: new Date(),
    };

    if ("assignee_staff_id" in input) {
      const nextAssignee = input.assignee_staff_id?.trim() || null;
      if (nextAssignee) {
        const [assigneeRow] = await tx
          .select({ id: staff.id, store_id: staff.store_id })
          .from(staff)
          .where(eq(staff.id, nextAssignee))
          .limit(1);
        if (!assigneeRow) {
          throw new ValidationError("Assigned staff member does not exist");
        }
        if (actor.allowedStoreId && assigneeRow.store_id && assigneeRow.store_id !== actor.allowedStoreId) {
          throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
        }
      }
      nextSet.assignee_staff_id = nextAssignee;
      if (nextAssignee && current.status === "open" && !input.status) {
        nextSet.status = "in_progress";
      }
    }

    if ("due_at" in input) {
      if (!input.due_at) {
        nextSet.due_at = null;
      } else {
        const dt = input.due_at instanceof Date ? input.due_at : new Date(String(input.due_at));
        if (Number.isNaN(dt.getTime())) {
          throw new ValidationError("Invalid due_at timestamp");
        }
        nextSet.due_at = dt;
      }
    }

    if (input.priority !== undefined) {
      const p = input.priority.trim().toLowerCase();
      if (!VALID_TASK_PRIORITIES.has(p as AdminTaskPriority)) {
        throw new ValidationError("Invalid task priority");
      }
      nextSet.priority = p;
    }

    if (input.status !== undefined) {
      const st = input.status.trim().toLowerCase();
      if (!VALID_TASK_STATUSES.has(st as AdminTaskStatus)) {
        throw new ValidationError("Invalid task status");
      }
      nextSet.status = st;
      if (st === "resolved") {
        nextSet.resolved_at = new Date();
        nextSet.resolved_by = actor.staffId || actor.userId || null;
      } else {
        nextSet.resolved_at = null;
        nextSet.resolved_by = null;
      }
    }

    if ("resolution_note" in input) {
      nextSet.resolution_note = input.resolution_note?.trim() || null;
    }

    await tx.update(adminTasks).set(nextSet).where(eq(adminTasks.id, taskId));

    const [updated] = await tx
      .select()
      .from(adminTasks)
      .where(eq(adminTasks.id, taskId))
      .limit(1);

    await logAction(
      {
        userId: actor.staffId || actor.userId || null,
        action: "admin_task_update",
        entityType: "admin_task",
        entityId: taskId,
        ipAddress: actor.ipAddress ?? null,
        details: {
          before_status: current.status,
          after_status: updated.status,
          before_assignee: current.assignee_staff_id,
          after_assignee: updated.assignee_staff_id,
          due_at: updated.due_at?.toISOString() ?? null,
          resolution_note: updated.resolution_note ?? null,
        },
      },
      tx,
    );

    return updated;
  });
}

export async function createDraftPoFromLowStockTask(
  taskId: string,
  actor: { userId?: string | null; staffId?: string | null; allowedStoreId?: string | null },
) {
  const [task] = await db
    .select()
    .from(adminTasks)
    .where(eq(adminTasks.id, taskId))
    .limit(1);
  if (!task) {
    throw new NotFoundError("Task not found");
  }
  assertTaskStoreScope(task, actor.allowedStoreId);
  if (task.task_type !== "low_stock" || task.source_type !== "inventory") {
    throw new ValidationError("Draft PO generation is only supported for low-stock tasks");
  }

  // Reuse the PO already generated from this task unless it was cancelled, so repeated
  // clicks never create duplicate drafts.
  const taskDetails = task.details && typeof task.details === "object"
    ? (task.details as Record<string, unknown>)
    : {};
  const existingDraftId = typeof taskDetails.draft_po_id === "string" ? taskDetails.draft_po_id : null;
  if (existingDraftId) {
    const [existingPo] = await db
      .select()
      .from(posPurchaseOrders)
      .where(eq(posPurchaseOrders.id, existingDraftId))
      .limit(1);
    if (existingPo && existingPo.status !== "cancelled") {
      return { purchase_order: existingPo, deduplicated: true };
    }
  }

  const [invRow] = await db
    .select()
    .from(inventory)
    .where(eq(inventory.id, task.source_id))
    .limit(1);
  if (!invRow) {
    throw new NotFoundError("Inventory record not found");
  }
  if (actor.allowedStoreId && invRow.store_id !== actor.allowedStoreId) {
    throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
  }

  const quoteRows = await db
    .select({
      quote: supplierProducts,
      supplier_active: suppliers.is_active,
    })
    .from(supplierProducts)
    .innerJoin(suppliers, eq(supplierProducts.supplier_id, suppliers.id))
    .where(
      and(
        eq(supplierProducts.product_id, invRow.product_id),
        eq(supplierProducts.is_active, true),
        eq(suppliers.is_active, true),
      ),
    );

  const chosen = selectBestEffectiveQuoteForLowStock(
    quoteRows.map((r) => r.quote),
    invRow.variant_id,
  );
  if (!chosen) {
    throw new ValidationError("No active effective supplier quote found for this low-stock SKU");
  }

  const neededUnits = Math.max(1, Number(invRow.low_stock_threshold || 5) * 2 - Number(invRow.stock || 0));
  const packSize = Math.max(1, Number(chosen.pack_size || 1));
  const moq = Math.max(1, Number(chosen.moq || 1));
  const purchaseQty = Math.max(moq, Math.ceil(neededUnits / packSize));

  let targetWarehouseId = invRow.warehouse_id ?? null;
  if (!targetWarehouseId) {
    const preferredStoreId = invRow.store_id ?? actor.allowedStoreId ?? null;
    if (preferredStoreId) {
      const [storeWh] = await db
        .select({ warehouse_id: warehouses.id })
        .from(stores)
        .innerJoin(warehouses, eq(stores.warehouse_id, warehouses.id))
        .where(
          and(
            eq(stores.id, preferredStoreId),
            eq(warehouses.is_active, true),
            ne(warehouses.type, "supplier"),
          ),
        )
        .limit(1);
      targetWarehouseId = storeWh?.warehouse_id ?? null;
    }
  }
  if (!targetWarehouseId) {
    const ownStoreId = invRow.store_id ?? actor.allowedStoreId ?? null;
    const storeRows = await db
      .select({ id: stores.id, warehouse_id: stores.warehouse_id })
      .from(stores);
    const foreignWarehouseIds = new Set(
      storeRows
        .filter((s) => s.warehouse_id && s.id !== ownStoreId)
        .map((s) => s.warehouse_id as string),
    );
    const activeWhRows = await db
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(and(eq(warehouses.is_active, true), ne(warehouses.type, "supplier")));
    const safeWh = activeWhRows.find((w) => !foreignWarehouseIds.has(w.id));
    targetWarehouseId = safeWh?.id ?? null;
  }
  if (!targetWarehouseId) {
    throw new ValidationError("No active destination warehouse found for draft purchase order");
  }

  const poResult = await createWebPurchaseOrder(
    {
      supplier_id: chosen.supplier_id,
      location_id: targetWarehouseId,
      store_id: invRow.store_id ?? null,
      status: "draft",
      currency: chosen.currency || "MZN",
      notes: `Auto-created from low-stock task ${task.id}`,
      // Concurrent double-submits collapse onto one PO; a new key is used once the previous one is cancelled.
      idempotency_key: `low-stock-po:${task.id}:${existingDraftId ?? "first"}`,
      items: [
        {
          product_id: invRow.product_id,
          variant_id: invRow.variant_id ?? null,
          supplier_product_id: chosen.id,
          purchase_qty: purchaseQty,
          pack_price: Number(chosen.unit_price),
        },
      ],
    },
    {
      id: actor.userId ?? null,
      staffId: actor.staffId ?? null,
      allowedStoreId: actor.allowedStoreId ?? null,
    },
  );
  if (!poResult || !poResult.order?.id) {
    throw new ValidationError("Failed to create draft purchase order from low-stock task");
  }

  const prevDetails = task.details && typeof task.details === "object"
    ? (task.details as Record<string, unknown>)
    : {};
  await db
    .update(adminTasks)
    .set({
      status: task.status === "open" ? "in_progress" : task.status,
      details: {
        ...prevDetails,
        draft_po_id: poResult.order.id,
        draft_po_number: poResult.order.number,
      },
      updated_at: new Date(),
    })
    .where(eq(adminTasks.id, task.id));

  return {
    purchase_order: poResult.order,
  };
}
