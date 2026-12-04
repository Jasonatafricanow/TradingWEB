import { db } from "@/lib/db";
import {
  adminSavedViews,
  categories,
  productVariants,
  products,
} from "@/storage/database/shared/schema";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { ValidationError } from "@/lib/errors";
import { logAction } from "@/services/admin/audit-service";
import {
  type AdminProductFilters,
  type ProductSearchGranularity,
  PRODUCT_VIEW_CONDITIONS,
  SKU_VIEW_CONDITIONS,
  buildAdminCatalogWhere,
  mergeTags,
} from "@/services/admin/products-service";

export interface SavedViewFilters {
  search?: string;
  type?: string;
  status?: string;
  view?: string;
  category_id?: string;
  supplier_id?: string;
  granularity?: ProductSearchGranularity;
}

export interface AdminSavedViewRecord {
  id: string;
  scope: string;
  name: string;
  filters: SavedViewFilters;
  created_by: string | null;
  created_at: Date;
}

export interface BulkSelectionScope {
  ids?: string[];
  selection_mode?: "explicit" | "matching";
  granularity?: ProductSearchGranularity;
  filters?: AdminProductFilters;
  excluded_ids?: string[];
}

export interface BulkNumericRule {
  mode: "set" | "increase_percent" | "decrease_percent" | "increase_fixed" | "decrease_fixed";
  value: number;
}

export interface BulkSkuEditRules {
  price_rule?: BulkNumericRule;
  cost_rule?: BulkNumericRule;
  category_id?: string | null;
  tags?: {
    mode: "add" | "remove" | "replace";
    values: string[];
  };
}

export interface ResolvedSkuTargetRow {
  row_id: string;
  product_id: string;
  variant_id: string | null;
  product_title: string;
  variant_title: string | null;
  sku: string | null;
  barcode: string | null;
  current_price: number;
  current_cost: number | null;
  category_id: string;
  category_name: string | null;
  tags: string | null;
}

export interface BulkSkuPreviewRow {
  row_id: string;
  product_id: string;
  variant_id: string | null;
  product_title: string;
  variant_title: string | null;
  sku: string | null;
  barcode: string | null;
  current_price: number;
  next_price: number;
  current_cost: number | null;
  next_cost: number | null;
  current_category_id: string;
  next_category_id: string;
  current_category_name: string | null;
  next_category_name: string | null;
  current_tags: string | null;
  next_tags: string | null;
  changed: boolean;
}

const VALID_RULE_MODES = new Set([
  "set",
  "increase_percent",
  "decrease_percent",
  "increase_fixed",
  "decrease_fixed",
]);

function normalizeIdList(values: unknown, maxCount = 2000): string[] {
  if (!Array.isArray(values)) return [];
  const deduped = Array.from(
    new Set(values.map((item) => String(item ?? "").trim()).filter(Boolean)),
  );
  if (deduped.length > maxCount) {
    throw new ValidationError(`Bulk operation supports up to ${maxCount} items at a time`);
  }
  return deduped;
}

export function sanitizeSavedViewFilters(raw: unknown): SavedViewFilters {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const granularity = input.granularity === "sku" ? "sku" : "product";
  const result: SavedViewFilters = { granularity };
  if (typeof input.search === "string" && input.search.trim()) {
    result.search = input.search.trim().slice(0, 200);
  }
  if (typeof input.type === "string" && input.type.trim() && input.type !== "all") {
    result.type = input.type.trim().slice(0, 60);
  }
  if (typeof input.status === "string" && input.status.trim() && input.status !== "all") {
    result.status = input.status.trim().slice(0, 40);
  }
  if (typeof input.view === "string" && input.view.trim() && input.view !== "all") {
    result.view = input.view.trim().slice(0, 60);
  }
  const rawCategory =
    typeof input.category_id === "string"
      ? input.category_id
      : typeof input.categoryId === "string"
        ? input.categoryId
        : "";
  if (rawCategory.trim() && rawCategory !== "all") {
    result.category_id = rawCategory.trim().slice(0, 60);
  }
  const rawSupplier =
    typeof input.supplier_id === "string"
      ? input.supplier_id
      : typeof input.supplierId === "string"
        ? input.supplierId
        : "";
  if (rawSupplier.trim() && rawSupplier !== "all") {
    result.supplier_id = rawSupplier.trim().slice(0, 60);
  }
  return result;
}

function toCatalogFilterArgs(filters: SavedViewFilters): AdminProductFilters {
  return {
    search: filters.search,
    type: filters.type,
    status: filters.status,
    view: filters.view,
    categoryId: filters.category_id,
    supplierId: filters.supplier_id,
    granularity: filters.granularity,
  };
}

function chunkValues<T>(items: T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

async function fetchAllMatchingRowsInBatches(
  baseQuery: string,
  params: Array<string | number>,
  batchSize = 2000,
): Promise<Array<Record<string, unknown>>> {
  const allRows: Array<Record<string, unknown>> = [];
  let offset = 0;
  while (true) {
    const [batch] = await db.$client.execute(
      `${baseQuery} LIMIT ? OFFSET ?`,
      [...params, String(batchSize), String(offset)],
    );
    const typed = (batch as Array<Record<string, unknown>>) || [];
    allRows.push(...typed);
    if (typed.length < batchSize) break;
    offset += typed.length;
  }
  return allRows;
}

export async function listSavedViews(scope = "products"): Promise<AdminSavedViewRecord[]> {
  const rows = await db
    .select()
    .from(adminSavedViews)
    .where(eq(adminSavedViews.scope, scope))
    .orderBy(desc(adminSavedViews.created_at));

  return rows.map((row) => ({
    id: row.id,
    scope: row.scope,
    name: row.name,
    filters: sanitizeSavedViewFilters(row.filters),
    created_by: row.created_by ?? null,
    created_at: row.created_at,
  }));
}

export async function createSavedView(input: {
  scope?: string;
  name: string;
  filters: unknown;
  userId?: string | null;
}): Promise<AdminSavedViewRecord> {
  const scope = (input.scope || "products").trim() || "products";
  const name = String(input.name || "").trim();
  if (!name) {
    throw new ValidationError("Saved view name is required");
  }
  if (name.length > 120) {
    throw new ValidationError("Saved view name must be 120 characters or less");
  }
  const filters = sanitizeSavedViewFilters(input.filters);
  const id = randomUUID();

  await db.insert(adminSavedViews).values({
    id,
    scope,
    name,
    filters,
    created_by: input.userId ?? null,
    updated_at: new Date(),
  });

  const [created] = await db
    .select()
    .from(adminSavedViews)
    .where(eq(adminSavedViews.id, id))
    .limit(1);

  return {
    id,
    scope,
    name,
    filters: sanitizeSavedViewFilters(created?.filters ?? filters),
    created_by: created?.created_by ?? input.userId ?? null,
    created_at: created?.created_at ?? new Date(),
  };
}

export async function deleteSavedView(id: string, scope = "products"): Promise<boolean> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new ValidationError("Saved view id is required");
  }
  const [existing] = await db
    .select({ id: adminSavedViews.id })
    .from(adminSavedViews)
    .where(and(eq(adminSavedViews.id, cleanId), eq(adminSavedViews.scope, scope)))
    .limit(1);
  if (!existing) return false;

  await db
    .delete(adminSavedViews)
    .where(and(eq(adminSavedViews.id, cleanId), eq(adminSavedViews.scope, scope)));
  return true;
}

/**
 * Resolves product IDs from either explicit cross-page selections or a saved/live filter scope.
 */
export async function resolveTargetProductIds(scope: BulkSelectionScope): Promise<string[]> {
  if (scope.selection_mode !== "matching") {
    const ids = normalizeIdList(scope.ids, 2000);
    if (ids.length === 0) {
      throw new ValidationError("Select at least one product");
    }
    if (scope.granularity === "sku") {
      // Map any variant IDs to their parent product_id while preserving direct product IDs
      const variantToProduct = new Map<string, string>();
      for (const chunk of chunkValues(ids, 500)) {
        const rows = await db
          .select({ id: productVariants.id, product_id: productVariants.product_id })
          .from(productVariants)
          .where(inArray(productVariants.id, chunk));
        for (const row of rows) {
          variantToProduct.set(row.id, row.product_id);
        }
      }
      return Array.from(new Set(ids.map((id) => variantToProduct.get(id) ?? id)));
    }
    return ids;
  }

  const sanitized = sanitizeSavedViewFilters(scope.filters ?? {});
  const isSkuScope = scope.granularity === "sku" || sanitized.granularity === "sku";
  const excludedSet = new Set(normalizeIdList(scope.excluded_ids, Number.MAX_SAFE_INTEGER));

  if (isSkuScope) {
    const { whereSql, params } = buildAdminCatalogWhere(
      toCatalogFilterArgs(sanitized),
      false,
      SKU_VIEW_CONDITIONS,
    );
    const rows = await fetchAllMatchingRowsInBatches(
      `SELECT COALESCE(pv.id, p.id) AS row_id, p.id AS product_id, pv.id AS variant_id
       FROM products p
       LEFT JOIN product_variants pv ON pv.product_id = p.id${whereSql}
       ORDER BY p.created_at DESC, p.id ASC, pv.position ASC, pv.id ASC`,
      params,
    );

    // Exclude any product whose product_id or any of its SKU/variant row IDs was unchecked
    // so product-level bulk actions never mutate or delete an unchecked SKU row.
    const excludedProductIds = new Set<string>(excludedSet);
    for (const row of rows) {
      const rowId = String(row.row_id || "");
      const productId = String(row.product_id || "");
      const variantId = row.variant_id ? String(row.variant_id) : "";
      if (excludedSet.has(rowId) || excludedSet.has(productId) || (variantId && excludedSet.has(variantId))) {
        if (productId) excludedProductIds.add(productId);
      }
    }

    const resolved: string[] = [];
    const seenProducts = new Set<string>();
    for (const row of rows) {
      const productId = String(row.product_id || "");
      if (!productId || excludedProductIds.has(productId) || seenProducts.has(productId)) continue;
      seenProducts.add(productId);
      resolved.push(productId);
    }

    if (resolved.length === 0) {
      throw new ValidationError("No matching products selected");
    }
    return resolved;
  }

  const { whereSql, params } = buildAdminCatalogWhere(
    toCatalogFilterArgs(sanitized),
    true,
    PRODUCT_VIEW_CONDITIONS,
  );
  const rows = await fetchAllMatchingRowsInBatches(
    `SELECT p.id FROM products p${whereSql} ORDER BY p.created_at DESC, p.id ASC`,
    params,
  );
  const resolved = rows
    .map((row) => String(row.id || ""))
    .filter((id) => Boolean(id) && !excludedSet.has(id));

  if (resolved.length === 0) {
    throw new ValidationError("No matching products selected");
  }
  return resolved;
}

function validateNumericRule(rule: unknown, label: string): BulkNumericRule | undefined {
  if (rule === undefined || rule === null) return undefined;
  if (typeof rule !== "object") {
    throw new ValidationError(`${label} must be an object`);
  }
  const raw = rule as Record<string, unknown>;
  const mode = String(raw.mode || "").trim();
  if (!VALID_RULE_MODES.has(mode)) {
    throw new ValidationError(`Invalid ${label} mode`);
  }
  const numericValue = Number(raw.value);
  if (!Number.isFinite(numericValue) || numericValue < 0) {
    throw new ValidationError(`${label} value must be a non-negative number`);
  }
  return { mode: mode as BulkNumericRule["mode"], value: numericValue };
}

function computeAdjustedMoney(base: number | null, rule: BulkNumericRule | undefined, fieldLabel: string): number | null {
  if (!rule) return base;
  if (rule.mode === "set") {
    return Number(rule.value.toFixed(2));
  }
  if (base === null) return null;
  let next = base;
  if (rule.mode === "increase_percent") {
    next = base * (1 + rule.value / 100);
  } else if (rule.mode === "decrease_percent") {
    next = base * (1 - rule.value / 100);
  } else if (rule.mode === "increase_fixed") {
    next = base + rule.value;
  } else if (rule.mode === "decrease_fixed") {
    next = base - rule.value;
  }
  const rounded = Number(next.toFixed(2));
  if (!Number.isFinite(rounded) || rounded < 0) {
    throw new ValidationError(`${fieldLabel} adjustment resulted in a negative value`);
  }
  return rounded;
}

export async function resolveTargetSkuRows(scope: BulkSelectionScope): Promise<ResolvedSkuTargetRow[]> {
  const selectSql = `SELECT
    COALESCE(pv.id, p.id) AS row_id,
    p.id AS product_id,
    pv.id AS variant_id,
    p.title AS product_title,
    pv.title AS variant_title,
    pv.sku AS variant_sku,
    COALESCE(pv.barcode, p.barcode) AS effective_barcode,
    COALESCE(pv.price, p.price) AS effective_price,
    COALESCE(NULLIF(pv.cost, 0), NULLIF(p.cost_price, 0)) AS effective_cost,
    p.category_id AS category_id,
    c.name AS category_name,
    p.tags AS tags
  FROM products p
  LEFT JOIN categories c ON p.category_id = c.id
  LEFT JOIN product_variants pv ON pv.product_id = p.id`;

  let rawRows: Array<Record<string, unknown>> = [];

  if (scope.selection_mode === "matching") {
    const sanitized = sanitizeSavedViewFilters(scope.filters ?? {});
    const isSkuFilter = scope.granularity === "sku" || sanitized.granularity === "sku";
    const { whereSql, params } = buildAdminCatalogWhere(
      toCatalogFilterArgs(sanitized),
      !isSkuFilter,
      isSkuFilter ? SKU_VIEW_CONDITIONS : PRODUCT_VIEW_CONDITIONS,
    );
    const rows = await fetchAllMatchingRowsInBatches(
      `${selectSql}${whereSql} ORDER BY p.created_at DESC, p.id ASC, pv.position ASC, pv.id ASC`,
      params,
    );
    const excluded = new Set(normalizeIdList(scope.excluded_ids, Number.MAX_SAFE_INTEGER));
    rawRows = rows.filter((row) => {
      const rowId = String(row.row_id || "");
      const productId = String(row.product_id || "");
      return !excluded.has(rowId) && !excluded.has(productId);
    });
  } else {
    const ids = normalizeIdList(scope.ids, Number.MAX_SAFE_INTEGER);
    if (ids.length === 0) {
      throw new ValidationError("Select at least one product or SKU");
    }
    rawRows = [];
    for (const idChunk of chunkValues(ids, 500)) {
      const placeholders = idChunk.map(() => "?").join(", ");
      const whereClause =
        scope.granularity === "sku"
          ? ` WHERE (pv.id IN (${placeholders}) OR (pv.id IS NULL AND p.id IN (${placeholders})))`
          : ` WHERE p.id IN (${placeholders})`;
      const queryParams = scope.granularity === "sku" ? [...idChunk, ...idChunk] : idChunk;
      const [rows] = await db.$client.execute(
        `${selectSql}${whereClause} ORDER BY p.created_at DESC, pv.position ASC`,
        queryParams,
      );
      rawRows.push(...((rows as Array<Record<string, unknown>>) || []));
    }
  }

  if (rawRows.length === 0) {
    throw new ValidationError("No matching SKUs found for bulk edit");
  }

  return rawRows.map((row) => ({
    row_id: String(row.row_id || ""),
    product_id: String(row.product_id || ""),
    variant_id: row.variant_id ? String(row.variant_id) : null,
    product_title: String(row.product_title || ""),
    variant_title: row.variant_title ? String(row.variant_title) : null,
    sku: row.variant_sku ? String(row.variant_sku) : null,
    barcode: row.effective_barcode ? String(row.effective_barcode) : null,
    current_price: Number(row.effective_price ?? 0),
    current_cost:
      row.effective_cost !== null && row.effective_cost !== undefined
        ? Number(row.effective_cost)
        : null,
    category_id: String(row.category_id || ""),
    category_name: row.category_name ? String(row.category_name) : null,
    tags: row.tags !== null && row.tags !== undefined ? String(row.tags) : null,
  }));
}

async function normalizeAndValidateRules(rawRules: BulkSkuEditRules): Promise<{
  rules: BulkSkuEditRules;
  targetCategoryName: string | null;
}> {
  const priceRule = validateNumericRule(rawRules.price_rule, "Price rule");
  const costRule = validateNumericRule(rawRules.cost_rule, "Cost rule");
  let categoryId: string | undefined;
  let targetCategoryName: string | null = null;

  if (rawRules.category_id !== undefined && rawRules.category_id !== null && String(rawRules.category_id).trim()) {
    const cid = String(rawRules.category_id).trim();
    const [category] = await db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(eq(categories.id, cid))
      .limit(1);
    if (!category) {
      throw new ValidationError("Category does not exist");
    }
    categoryId = cid;
    targetCategoryName = category.name;
  }

  let tags: BulkSkuEditRules["tags"];
  if (rawRules.tags) {
    const mode = rawRules.tags.mode;
    if (mode !== "add" && mode !== "remove" && mode !== "replace") {
      throw new ValidationError("Invalid tag update mode");
    }
    const values = Array.from(
      new Set((rawRules.tags.values || []).map((v) => String(v || "").trim()).filter(Boolean)),
    );
    if (values.length === 0 && mode !== "replace") {
      throw new ValidationError("Enter at least one tag");
    }
    if (values.some((tag) => tag.length > 80)) {
      throw new ValidationError("Each tag must be 80 characters or less");
    }
    tags = { mode, values };
  }

  if (!priceRule && !costRule && !categoryId && !tags) {
    throw new ValidationError("Specify at least one bulk SKU edit rule");
  }

  return {
    rules: {
      price_rule: priceRule,
      cost_rule: costRule,
      category_id: categoryId,
      tags,
    },
    targetCategoryName,
  };
}

function buildSkuPreviewRows(
  targets: ResolvedSkuTargetRow[],
  rules: BulkSkuEditRules,
  targetCategoryName: string | null,
) {
  const warnings: string[] = [];
  let missingCostSkipped = 0;

  const previewRows: BulkSkuPreviewRow[] = targets.map((row) => {
    const nextPrice =
      computeAdjustedMoney(row.current_price, rules.price_rule, "Price") ?? row.current_price;

    let nextCost = row.current_cost;
    if (rules.cost_rule) {
      if (row.current_cost === null && rules.cost_rule.mode !== "set") {
        missingCostSkipped += 1;
      } else {
        nextCost = computeAdjustedMoney(row.current_cost, rules.cost_rule, "Cost");
      }
    }

    const nextCategoryId = rules.category_id ?? row.category_id;
    const nextCategoryName = rules.category_id ? targetCategoryName : row.category_name;
    const nextTags = rules.tags ? mergeTags(row.tags, rules.tags) : row.tags;

    const changed =
      Math.abs(nextPrice - row.current_price) > 0.001 ||
      nextCost !== row.current_cost ||
      nextCategoryId !== row.category_id ||
      (nextTags ?? "") !== (row.tags ?? "");

    return {
      row_id: row.row_id,
      product_id: row.product_id,
      variant_id: row.variant_id,
      product_title: row.product_title,
      variant_title: row.variant_title,
      sku: row.sku,
      barcode: row.barcode,
      current_price: row.current_price,
      next_price: nextPrice,
      current_cost: row.current_cost,
      next_cost: nextCost,
      current_category_id: row.category_id,
      next_category_id: nextCategoryId,
      current_category_name: row.category_name,
      next_category_name: nextCategoryName,
      current_tags: row.tags,
      next_tags: nextTags,
      changed,
    };
  });

  if (missingCostSkipped > 0) {
    warnings.push(
      `${missingCostSkipped} SKU(s) had no existing cost and were skipped for relative cost adjustment`,
    );
  }

  const affectedProductIds = new Set(
    previewRows.filter((row) => row.changed).map((row) => row.product_id),
  );

  return {
    previewRows,
    warnings,
    changedSkus: previewRows.filter((row) => row.changed).length,
    affectedProductCount: affectedProductIds.size,
  };
}

export async function previewBulkSkuEdit(
  scope: BulkSelectionScope,
  rawRules: BulkSkuEditRules,
) {
  const { rules, targetCategoryName } = await normalizeAndValidateRules(rawRules);
  const targets = await resolveTargetSkuRows(scope);
  const { previewRows, warnings, changedSkus, affectedProductCount } = buildSkuPreviewRows(
    targets,
    rules,
    targetCategoryName,
  );

  return {
    total_skus: previewRows.length,
    changed_skus: changedSkus,
    affected_product_count: affectedProductCount,
    warnings,
    preview_rows: previewRows.slice(0, 200),
  };
}

/**
 * Applies rule-based SKU edits atomically and logs a single consolidated batch audit entry.
 */
export async function applyBulkSkuEdit(
  scope: BulkSelectionScope,
  rawRules: BulkSkuEditRules,
  actor: { userId?: string | null; ipAddress?: string | null },
) {
  const { rules, targetCategoryName } = await normalizeAndValidateRules(rawRules);
  const targets = await resolveTargetSkuRows(scope);
  const { previewRows, warnings } = buildSkuPreviewRows(
    targets,
    rules,
    targetCategoryName,
  );

  const changedRows = previewRows.filter((row) => row.changed);
  if (changedRows.length === 0) {
    return {
      updated_skus: 0,
      updated_products: 0,
      warnings,
      preview_rows: [],
    };
  }

  const affectedProductIds = Array.from(new Set(changedRows.map((row) => row.product_id)));
  const variantPriceTouchedProductIds = Array.from(
    new Set(
      changedRows
        .filter((row) => row.variant_id && Math.abs(row.next_price - row.current_price) > 0.001)
        .map((row) => row.product_id),
    ),
  );

  await db.transaction(async (tx) => {
    const now = new Date();

    for (const row of changedRows) {
      if (row.variant_id) {
        const variantSet: Partial<typeof productVariants.$inferInsert> = {};
        let dirty = false;
        if (Math.abs(row.next_price - row.current_price) > 0.001) {
          variantSet.price = row.next_price.toFixed(2);
          dirty = true;
        }
        if (row.next_cost !== row.current_cost && row.next_cost !== null) {
          variantSet.cost = row.next_cost.toFixed(2);
          dirty = true;
        }
        if (dirty) {
          await tx
            .update(productVariants)
            .set(variantSet)
            .where(eq(productVariants.id, row.variant_id));
        }
      } else {
        const productPriceSet: Partial<typeof products.$inferInsert> = { updated_at: now };
        let dirty = false;
        if (Math.abs(row.next_price - row.current_price) > 0.001) {
          productPriceSet.price = row.next_price.toFixed(2);
          dirty = true;
        }
        if (row.next_cost !== row.current_cost && row.next_cost !== null) {
          productPriceSet.cost_price = row.next_cost.toFixed(2);
          dirty = true;
        }
        if (dirty) {
          await tx
            .update(products)
            .set(productPriceSet)
            .where(eq(products.id, row.product_id));
        }
      }
    }

    // Keep product header min price synchronized when variant prices change.
    for (const pid of variantPriceTouchedProductIds) {
      const [minRow] = await tx
        .select({
          minPrice: sql<string | null>`MIN(${productVariants.price})`,
        })
        .from(productVariants)
        .where(eq(productVariants.product_id, pid));
      if (minRow?.minPrice !== null && minRow?.minPrice !== undefined) {
        await tx
          .update(products)
          .set({ price: String(minRow.minPrice), updated_at: now })
          .where(eq(products.id, pid));
      }
    }

    if (rules.category_id || rules.tags) {
      const productSampleById = new Map<string, BulkSkuPreviewRow>();
      for (const row of changedRows) {
        if (!productSampleById.has(row.product_id)) {
          productSampleById.set(row.product_id, row);
        }
      }

      if (rules.category_id) {
        for (const chunk of chunkValues(affectedProductIds, 500)) {
          await tx
            .update(products)
            .set({ category_id: rules.category_id, updated_at: now })
            .where(inArray(products.id, chunk));
        }
      }

      if (rules.tags) {
        for (const [pid, sample] of productSampleById.entries()) {
          if ((sample.next_tags ?? "") !== (sample.current_tags ?? "")) {
            await tx
              .update(products)
              .set({ tags: sample.next_tags ?? "", updated_at: now })
              .where(eq(products.id, pid));
          }
        }
      }
    }

    await logAction(
      {
        userId: actor.userId ?? null,
        action: "bulk_sku_edit",
        entityType: "product",
        entityId: affectedProductIds[0],
        ipAddress: actor.ipAddress ?? null,
        details: {
          source: "bulk_sku_edit",
          selection_mode: scope.selection_mode ?? "explicit",
          granularity: scope.granularity ?? "sku",
          filters: scope.filters ?? null,
          rules,
          updated_skus: changedRows.length,
          updated_products: affectedProductIds.length,
          product_ids: affectedProductIds.slice(0, 50),
          sample_changes: changedRows.slice(0, 10).map((item) => ({
            product_id: item.product_id,
            variant_id: item.variant_id,
            sku: item.sku,
            current_price: item.current_price,
            next_price: item.next_price,
            current_category_id: item.current_category_id,
            next_category_id: item.next_category_id,
            current_tags: item.current_tags,
            next_tags: item.next_tags,
          })),
        },
      },
      tx,
    );
  });

  return {
    updated_skus: changedRows.length,
    updated_products: affectedProductIds.length,
    warnings,
    preview_rows: changedRows.slice(0, 50),
  };
}
