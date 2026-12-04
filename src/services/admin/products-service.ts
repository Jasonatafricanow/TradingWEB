import { db } from '@/lib/db';
import { eq, and, isNull, inArray, sql } from 'drizzle-orm';
import {
  externalSourceMappings,
  inventory,
  orderItems,
  posPurchaseOrderItems,
  posPurchaseReceiptItems,
  productImages,
  products,
  productVariants,
  transferItems,
} from '@/storage/database/shared/schema';
import { randomUUID } from 'node:crypto';
import { IS_DEMO_MODE } from '@/config/constants';
import { DEMO_PRODUCTS as CATALOG_PRODUCTS } from '@/lib/demo/catalog';
import { AppError, ConflictError } from '@/lib/errors';
import { API_MESSAGES } from '@/lib/api-messages';
import {
  evaluateProductPublishReadiness,
  maybePublishDueProducts,
} from '@/services/admin/product-lifecycle-service';

interface MockProduct {
  id: string; title?: string; title_en?: string; title_pt?: string; title_ja?: string; title_es?: string;
  description?: string; description_en?: string; description_pt?: string; description_ja?: string; description_es?: string;
  price: string; category_id?: string; category_name?: string; type?: string; status?: string;
  duration?: string | null; delivery_method?: string; cost_price?: string; compare_at_price?: string;
  barcode?: string | null; vendor?: string | null; collection?: string | null; tags?: string | null;
  created_at: string; [key: string]: unknown;
}

export type ProductSearchGranularity = "product" | "sku";

export interface AdminProductFilters {
  search?: string;
  type?: string;
  status?: string;
  view?: string;
  categoryId?: string;
  supplierId?: string;
  granularity?: ProductSearchGranularity;
  page?: number;
  pageSize?: number;
}

export interface AdminCatalogListResult {
  data: Array<Record<string, unknown>>;
  total?: number;
  page?: number;
  pageSize?: number;
  granularity?: ProductSearchGranularity;
  viewCounts?: Record<string, number> | null;
  error: unknown;
}

interface BulkCatalogUpdate {
  category_id?: string;
  vendor?: string | null;
  collection?: string | null;
  tags?: {
    mode: "add" | "remove" | "replace";
    values: string[];
  };
}

const MOCK_PRODUCTS: MockProduct[] = CATALOG_PRODUCTS.map((p) => ({ ...p })) as unknown as MockProduct[];

function normalizeAdminProductRow(row: Record<string, unknown>) {
  const categoryId = row.category_ref_id ? String(row.category_ref_id) : "";
  return {
    ...row,
    categories: categoryId
      ? {
          id: categoryId,
          name: String(row.category_name || ""),
          name_en: String(row.category_name_en || ""),
          type: String(row.category_type || ""),
        }
      : null,
  };
}

const WHOLE_PRODUCT_STOCK_SQL =
  "(SELECT COALESCE(SUM(inv_sum.stock), 0) FROM inventory inv_sum WHERE inv_sum.product_id = p.id)";

const VARIANT_STOCK_SQL = (alias: string) =>
  `(SELECT COALESCE(SUM(inv_v.stock), 0) FROM inventory inv_v WHERE inv_v.product_id = p.id AND inv_v.variant_id = ${alias}.id)`;

const HAS_VARIANTS_SQL = "EXISTS (SELECT 1 FROM product_variants pv_chk WHERE pv_chk.product_id = p.id)";
const NO_VARIANTS_SQL = "NOT EXISTS (SELECT 1 FROM product_variants pv_none WHERE pv_none.product_id = p.id)";

const EFFECTIVE_VARIANT_COST_SQL = (alias: string) =>
  `COALESCE(NULLIF(${alias}.cost, 0), NULLIF(p.cost_price, 0))`;

const PRODUCT_MISSING_COST_SQL = `(
  (${NO_VARIANTS_SQL} AND (p.cost_price IS NULL OR p.cost_price <= 0))
  OR (
    ${HAS_VARIANTS_SQL}
    AND EXISTS (
      SELECT 1 FROM product_variants pv_mc
      WHERE pv_mc.product_id = p.id
        AND (${EFFECTIVE_VARIANT_COST_SQL("pv_mc")} IS NULL OR ${EFFECTIVE_VARIANT_COST_SQL("pv_mc")} <= 0)
    )
  )
)`;

const PRODUCT_VARIANT_OOS_SQL = `(
  p.type = 'physical'
  AND (
    (${NO_VARIANTS_SQL} AND ${WHOLE_PRODUCT_STOCK_SQL} <= 0)
    OR (
      ${HAS_VARIANTS_SQL}
      AND EXISTS (
        SELECT 1 FROM product_variants pv_oos
        WHERE pv_oos.product_id = p.id
          AND ${VARIANT_STOCK_SQL("pv_oos")} <= 0
      )
    )
  )
)`;

const SKU_ROW_STOCK_SQL = `CASE WHEN pv.id IS NOT NULL THEN ${VARIANT_STOCK_SQL("pv")} ELSE ${WHOLE_PRODUCT_STOCK_SQL} END`;
const SKU_EFFECTIVE_COST_SQL = `CASE WHEN pv.id IS NOT NULL THEN ${EFFECTIVE_VARIANT_COST_SQL("pv")} ELSE NULLIF(p.cost_price, 0) END`;

export const PRODUCT_VIEW_CONDITIONS: Record<string, string> = {
  active: "p.status = 'active'",
  inactive: "p.status = 'inactive'",
  sold: "p.status = 'sold'",
  needs_media: "(NULLIF(TRIM(COALESCE(p.image_key, '')), '') IS NULL AND NOT EXISTS (SELECT 1 FROM product_images pi WHERE pi.product_id = p.id))",
  needs_seo: "(NULLIF(TRIM(COALESCE(p.meta_title, '')), '') IS NULL OR NULLIF(TRIM(COALESCE(p.meta_description, '')), '') IS NULL)",
  needs_pt: "(NULLIF(TRIM(COALESCE(p.title_pt, '')), '') IS NULL OR NULLIF(TRIM(COALESCE(p.description_pt, '')), '') IS NULL)",
  missing_cost: PRODUCT_MISSING_COST_SQL,
  out_of_stock: `(p.type = 'physical' AND ${WHOLE_PRODUCT_STOCK_SQL} <= 0)`,
  whole_out_of_stock: `(p.type = 'physical' AND ${WHOLE_PRODUCT_STOCK_SQL} <= 0)`,
  variant_out_of_stock: PRODUCT_VARIANT_OOS_SQL,
  draft: "p.publish_status = 'draft'",
  in_review: "p.publish_status = 'in_review'",
  scheduled: "p.publish_status = 'scheduled'",
  archived: "p.publish_status = 'archived'",
};

export const SKU_VIEW_CONDITIONS: Record<string, string> = {
  active: PRODUCT_VIEW_CONDITIONS.active,
  inactive: PRODUCT_VIEW_CONDITIONS.inactive,
  sold: PRODUCT_VIEW_CONDITIONS.sold,
  needs_media: PRODUCT_VIEW_CONDITIONS.needs_media,
  needs_seo: PRODUCT_VIEW_CONDITIONS.needs_seo,
  needs_pt: PRODUCT_VIEW_CONDITIONS.needs_pt,
  missing_cost: `(${SKU_EFFECTIVE_COST_SQL} IS NULL OR ${SKU_EFFECTIVE_COST_SQL} <= 0)`,
  out_of_stock: `(p.type = 'physical' AND ${SKU_ROW_STOCK_SQL} <= 0)`,
  variant_out_of_stock: `(p.type = 'physical' AND ${SKU_ROW_STOCK_SQL} <= 0)`,
  whole_out_of_stock: `(p.type = 'physical' AND ${WHOLE_PRODUCT_STOCK_SQL} <= 0)`,
  draft: PRODUCT_VIEW_CONDITIONS.draft,
  in_review: PRODUCT_VIEW_CONDITIONS.in_review,
  scheduled: PRODUCT_VIEW_CONDITIONS.scheduled,
  archived: PRODUCT_VIEW_CONDITIONS.archived,
};

function getViewCondition(view?: string, conditions: Record<string, string> = PRODUCT_VIEW_CONDITIONS) {
  if (!view || view === "all") return null;
  return conditions[view] || null;
}

const PRODUCT_SEARCH_COLUMNS = [
  "p.title", "p.title_en", "p.title_pt",
  "p.description", "p.description_en", "p.description_pt",
  "p.barcode", "p.vendor", "p.collection", "p.tags",
] as const;

const VARIANT_SEARCH_COLUMNS = (alias: string) => [
  `${alias}.sku`, `${alias}.barcode`, `${alias}.title`,
  `${alias}.option1`, `${alias}.option2`, `${alias}.option3`,
];

function buildSearchCondition(search: string, includeVariantExists: boolean): { clause: string; params: string[] } {
  const keyword = `%${search}%`;
  const productLikes = PRODUCT_SEARCH_COLUMNS.map((col) => `${col} LIKE ?`);
  const variantCols = VARIANT_SEARCH_COLUMNS(includeVariantExists ? "pv_s" : "pv");
  const variantLikes = variantCols.map((col) => `${col} LIKE ?`);

  if (includeVariantExists) {
    const clause = `(${productLikes.join(" OR ")} OR EXISTS (SELECT 1 FROM product_variants pv_s WHERE pv_s.product_id = p.id AND (${variantLikes.join(" OR ")})))`;
    return {
      clause,
      params: Array(productLikes.length + variantLikes.length).fill(keyword),
    };
  }

  const clause = `(${[...productLikes, ...variantLikes].join(" OR ")})`;
  return {
    clause,
    params: Array(productLikes.length + variantLikes.length).fill(keyword),
  };
}

function calculateMockViewCounts(data: MockProduct[]) {
  const outOfStock = data.filter((product) => product.type === "physical" && Number(product.stock || 0) <= 0).length;
  return {
    all: data.length,
    active: data.filter((product) => product.status === "active").length,
    inactive: data.filter((product) => product.status === "inactive").length,
    sold: data.filter((product) => product.status === "sold").length,
    needs_media: data.filter((product) => !product.image_key).length,
    needs_seo: data.filter((product) => !product.meta_title || !product.meta_description).length,
    needs_pt: data.filter((product) => !product.title_pt || !product.description_pt).length,
    missing_cost: data.filter((product) => !product.cost_price || Number(product.cost_price) <= 0).length,
    out_of_stock: outOfStock,
    variant_out_of_stock: outOfStock,
    whole_out_of_stock: outOfStock,
    draft: data.filter((product) => product.status === "inactive").length,
    in_review: 0,
    scheduled: 0,
    archived: 0,
  };
}

function mapViewCountRow(row: Record<string, string | number | null>) {
  return {
    all: Number(row.all_count || 0),
    active: Number(row.active_count || 0),
    inactive: Number(row.inactive_count || 0),
    sold: Number(row.sold_count || 0),
    needs_media: Number(row.needs_media_count || 0),
    needs_seo: Number(row.needs_seo_count || 0),
    needs_pt: Number(row.needs_pt_count || 0),
    missing_cost: Number(row.missing_cost_count || 0),
    out_of_stock: Number(row.out_of_stock_count || 0),
    variant_out_of_stock: Number(row.variant_out_of_stock_count || 0),
    whole_out_of_stock: Number(row.whole_out_of_stock_count || 0),
    draft: Number(row.draft_count || 0),
    in_review: Number(row.in_review_count || 0),
    scheduled: Number(row.scheduled_count || 0),
    archived: Number(row.archived_count || 0),
  };
}

function buildViewCountSelect(conditions: Record<string, string>) {
  return `SELECT
      COUNT(*) AS all_count,
      SUM(CASE WHEN ${conditions.active} THEN 1 ELSE 0 END) AS active_count,
      SUM(CASE WHEN ${conditions.inactive} THEN 1 ELSE 0 END) AS inactive_count,
      SUM(CASE WHEN ${conditions.sold} THEN 1 ELSE 0 END) AS sold_count,
      SUM(CASE WHEN ${conditions.needs_media} THEN 1 ELSE 0 END) AS needs_media_count,
      SUM(CASE WHEN ${conditions.needs_seo} THEN 1 ELSE 0 END) AS needs_seo_count,
      SUM(CASE WHEN ${conditions.needs_pt} THEN 1 ELSE 0 END) AS needs_pt_count,
      SUM(CASE WHEN ${conditions.missing_cost} THEN 1 ELSE 0 END) AS missing_cost_count,
      SUM(CASE WHEN ${conditions.out_of_stock} THEN 1 ELSE 0 END) AS out_of_stock_count,
      SUM(CASE WHEN ${conditions.variant_out_of_stock} THEN 1 ELSE 0 END) AS variant_out_of_stock_count,
      SUM(CASE WHEN ${conditions.whole_out_of_stock} THEN 1 ELSE 0 END) AS whole_out_of_stock_count,
      SUM(CASE WHEN ${conditions.draft} THEN 1 ELSE 0 END) AS draft_count,
      SUM(CASE WHEN ${conditions.in_review} THEN 1 ELSE 0 END) AS in_review_count,
      SUM(CASE WHEN ${conditions.scheduled} THEN 1 ELSE 0 END) AS scheduled_count,
      SUM(CASE WHEN ${conditions.archived} THEN 1 ELSE 0 END) AS archived_count`;
}

async function getProductViewCounts() {
  const [rows] = await db.$client.execute(
    `${buildViewCountSelect(PRODUCT_VIEW_CONDITIONS)} FROM products p`
  );
  return mapViewCountRow((rows as Array<Record<string, string | number | null>>)[0] || {});
}

async function getSkuViewCounts() {
  const [rows] = await db.$client.execute(
    `${buildViewCountSelect(SKU_VIEW_CONDITIONS)} FROM products p LEFT JOIN product_variants pv ON pv.product_id = p.id`
  );
  return mapViewCountRow((rows as Array<Record<string, string | number | null>>)[0] || {});
}

function toPositiveNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function computeMarginPercent(priceValue: unknown, costValue: unknown): number | null {
  const price = Number(priceValue);
  const cost = toPositiveNumberOrNull(costValue);
  if (!Number.isFinite(price) || price <= 0 || cost === null) return null;
  return Number((((price - cost) / price) * 100).toFixed(1));
}

function matchesSearchKeyword(keywordLower: string, values: Array<unknown>): boolean {
  return values.some((value) => String(value || "").toLowerCase().includes(keywordLower));
}

async function enrichAdminProductRows(
  rows: Array<Record<string, unknown>>,
  searchTerm?: string,
) {
  if (rows.length === 0) return [];
  const productIds = rows.map((row) => String(row.id || "")).filter(Boolean);
  const placeholders = productIds.map(() => "?").join(", ");

  const [[variantRows], [stockRows]] = await Promise.all([
    db.$client.execute(
      `SELECT pv.id, pv.product_id, pv.title, pv.sku, pv.barcode, pv.price, pv.compare_at_price, pv.cost, pv.option1, pv.option2, pv.option3, pv.position, pv.is_default
       FROM product_variants pv
       WHERE pv.product_id IN (${placeholders})
       ORDER BY pv.position ASC, pv.created_at ASC`,
      productIds
    ),
    db.$client.execute(
      `SELECT inv.product_id, inv.variant_id, COALESCE(SUM(inv.stock), 0) AS total_stock
       FROM inventory inv
       WHERE inv.product_id IN (${placeholders})
       GROUP BY inv.product_id, inv.variant_id`,
      productIds
    ),
  ]);

  const variantListByProduct = new Map<string, Array<Record<string, unknown>>>();
  for (const raw of variantRows as Array<Record<string, unknown>>) {
    const pid = String(raw.product_id || "");
    const existing = variantListByProduct.get(pid) || [];
    existing.push(raw);
    variantListByProduct.set(pid, existing);
  }

  const productTotalStock = new Map<string, number>();
  const variantStockMap = new Map<string, number>();
  for (const raw of stockRows as Array<Record<string, unknown>>) {
    const pid = String(raw.product_id || "");
    const vid = raw.variant_id ? String(raw.variant_id) : "";
    const qty = Number(raw.total_stock || 0);
    productTotalStock.set(pid, (productTotalStock.get(pid) || 0) + qty);
    if (vid) {
      variantStockMap.set(`${pid}:${vid}`, qty);
    }
  }

  const keywordLower = searchTerm?.trim().toLowerCase() || "";

  return rows.map((row) => {
    const normalized = normalizeAdminProductRow(row) as Record<string, unknown>;
    const pid = String(row.id || "");
    const isPhysical = String(row.type || "") === "physical";
    const totalStock = productTotalStock.get(pid) || 0;
    const headerCost = toPositiveNumberOrNull(row.cost_price);
    const variants = variantListByProduct.get(pid) || [];

    const enrichedVariants = variants.map((v) => {
      const vid = String(v.id || "");
      const skuStock = variantStockMap.get(`${pid}:${vid}`) || 0;
      const effectiveCost = toPositiveNumberOrNull(v.cost) ?? headerCost;
      const effectivePrice = Number(v.price ?? row.price ?? 0);
      return {
        id: vid,
        title: v.title ? String(v.title) : null,
        sku: v.sku ? String(v.sku) : null,
        barcode: v.barcode ? String(v.barcode) : null,
        price: effectivePrice,
        compare_at_price: v.compare_at_price !== null && v.compare_at_price !== undefined ? Number(v.compare_at_price) : null,
        cost: effectiveCost,
        margin_percent: computeMarginPercent(effectivePrice, effectiveCost),
        stock: skuStock,
        option1: v.option1 ? String(v.option1) : null,
        option2: v.option2 ? String(v.option2) : null,
        option3: v.option3 ? String(v.option3) : null,
        is_default: Boolean(v.is_default),
      };
    });

    const costs = enrichedVariants.length > 0
      ? enrichedVariants.map((v) => v.cost).filter((c): c is number => c !== null)
      : (headerCost !== null ? [headerCost] : []);
    const margins = enrichedVariants.length > 0
      ? enrichedVariants.map((v) => v.margin_percent).filter((m): m is number => m !== null)
      : (() => {
          const m = computeMarginPercent(row.price, headerCost);
          return m !== null ? [m] : [];
        })();

    const outOfStockVariantCount = !isPhysical
      ? 0
      : enrichedVariants.length > 0
        ? enrichedVariants.filter((v) => v.stock <= 0).length
        : (totalStock <= 0 ? 1 : 0);

    const missingCostVariantCount = enrichedVariants.length > 0
      ? enrichedVariants.filter((v) => v.cost === null).length
      : (headerCost === null ? 1 : 0);

    const matchedVariants = keywordLower
      ? enrichedVariants.filter((v) =>
          matchesSearchKeyword(keywordLower, [v.sku, v.barcode, v.title, v.option1, v.option2, v.option3])
        )
      : [];

    return {
      ...normalized,
      total_stock: totalStock,
      variant_count: enrichedVariants.length,
      out_of_stock_variant_count: outOfStockVariantCount,
      missing_cost_variant_count: missingCostVariantCount,
      effective_cost_min: costs.length > 0 ? Math.min(...costs) : null,
      effective_cost_max: costs.length > 0 ? Math.max(...costs) : null,
      margin_min: margins.length > 0 ? Math.min(...margins) : null,
      margin_max: margins.length > 0 ? Math.max(...margins) : null,
      variants_preview: enrichedVariants.slice(0, 5),
      matched_variants: matchedVariants,
    };
  });
}

export function buildAdminCatalogWhere(
  options: AdminProductFilters,
  includeVariantExists: boolean,
  viewConditions: Record<string, string>,
) {
  const where: string[] = [];
  const params: Array<string | number> = [];
  const search = options.search?.trim();
  if (search) {
    const searchCond = buildSearchCondition(search, includeVariantExists);
    where.push(searchCond.clause);
    params.push(...searchCond.params);
  }
  if (options.type && options.type !== "all") {
    where.push("p.type = ?");
    params.push(options.type);
  }
  if (options.status && options.status !== "all") {
    where.push("p.status = ?");
    params.push(options.status);
  }
  const categoryId = options.categoryId?.trim();
  if (categoryId && categoryId !== "all") {
    where.push("p.category_id = ?");
    params.push(categoryId);
  }
  const supplierId = options.supplierId?.trim();
  if (supplierId && supplierId !== "all") {
    if (includeVariantExists) {
      where.push("EXISTS (SELECT 1 FROM supplier_products sp_f WHERE sp_f.product_id = p.id AND sp_f.supplier_id = ?)");
    } else {
      where.push("EXISTS (SELECT 1 FROM supplier_products sp_f WHERE sp_f.product_id = p.id AND sp_f.supplier_id = ? AND (sp_f.variant_id IS NULL OR pv.id IS NULL OR sp_f.variant_id = pv.id))");
    }
    params.push(supplierId);
  }
  const viewCondition = getViewCondition(options.view, viewConditions);
  if (viewCondition) {
    where.push(viewCondition);
  }
  return {
    whereSql: where.length ? ` WHERE ${where.join(" AND ")}` : "",
    params,
  };
}

function normalizePagination(options: AdminProductFilters) {
  const page = Number.isFinite(options.page) && options.page && options.page > 0 ? Math.floor(options.page) : 1;
  const pageSize = Number.isFinite(options.pageSize) && options.pageSize && options.pageSize > 0
    ? Math.min(100, Math.floor(options.pageSize))
    : 20;
  return { page, pageSize, offset: (page - 1) * pageSize };
}

function queryMockProducts(options: AdminProductFilters) {
  const { page, pageSize, offset } = normalizePagination(options);
  let data = [...MOCK_PRODUCTS];
  const viewCounts = calculateMockViewCounts(data);
  const search = options.search?.trim().toLowerCase();
  if (search) {
    data = data.filter((product) =>
      [product.title, product.title_en, product.title_pt, product.description, product.description_en, product.description_pt, product.barcode]
        .some((value) => String(value || "").toLowerCase().includes(search))
    );
  }
  if (options.type && options.type !== "all") data = data.filter((product) => product.type === options.type);
  if (options.status && options.status !== "all") data = data.filter((product) => product.status === options.status);
  if (options.view && options.view !== "all") {
    data = data.filter((product) => {
      if (options.view === "active") return product.status === "active";
      if (options.view === "inactive") return product.status === "inactive";
      if (options.view === "sold") return product.status === "sold";
      if (options.view === "needs_media") return !product.image_key;
      if (options.view === "needs_seo") return !product.meta_title || !product.meta_description;
      if (options.view === "needs_pt") return !product.title_pt || !product.description_pt;
      if (options.view === "missing_cost") return !product.cost_price || Number(product.cost_price) <= 0;
      if (options.view === "out_of_stock" || options.view === "variant_out_of_stock" || options.view === "whole_out_of_stock") {
        return product.type === "physical" && Number(product.stock || 0) <= 0;
      }
      return true;
    });
  }
  const total = data.length;
  return {
    data: data.slice(offset, offset + pageSize) as Array<Record<string, unknown>>,
    total,
    page,
    pageSize,
    viewCounts,
    error: null,
  };
}

export async function listAdminProductSkus(options: AdminProductFilters = {}): Promise<AdminCatalogListResult> {
  try {
    const { page, pageSize, offset } = normalizePagination(options);
    if (IS_DEMO_MODE) {
      const base = queryMockProducts(options);
      return {
        ...base,
        granularity: "sku",
        data: base.data.map((item) => ({
          ...item,
          sku_key: String(item.id || ""),
          product_id: String(item.id || ""),
          variant_id: null,
          product_title: String(item.title || ""),
          variant_title: null,
          sku: item.barcode ? String(item.barcode) : null,
          product_barcode: item.barcode ? String(item.barcode) : null,
          cost: toPositiveNumberOrNull(item.cost_price),
          margin_percent: computeMarginPercent(item.price, item.cost_price),
          stock: Number(item.stock || 0),
          whole_product_stock: Number(item.stock || 0),
        })),
      };
    }

    const { whereSql, params } = buildAdminCatalogWhere(options, false, SKU_VIEW_CONDITIONS);
    await maybePublishDueProducts().catch(() => {});
    const viewCounts = await getSkuViewCounts().catch((error) => {
      console.error("[products] SKU view statistics unavailable", error);
      return null;
    });

    const baseFrom = "FROM products p LEFT JOIN categories c ON p.category_id = c.id LEFT JOIN product_variants pv ON pv.product_id = p.id";
    const [countRows] = await db.$client.execute(
      `SELECT COUNT(*) AS total ${baseFrom}${whereSql}`,
      params
    );
    const total = Number(((countRows as Array<{ total?: number | string }>)[0]?.total) || 0);

    const [rows] = await db.$client.execute(
      `SELECT p.*,
        c.id AS category_ref_id, c.name AS category_name, c.name_en AS category_name_en, c.type AS category_type,
        pv.id AS variant_id, pv.title AS variant_title, pv.sku AS variant_sku, pv.barcode AS variant_barcode,
        pv.price AS variant_price, pv.compare_at_price AS variant_compare_at_price, pv.cost AS variant_cost,
        pv.option1 AS variant_option1, pv.option2 AS variant_option2, pv.option3 AS variant_option3,
        pv.position AS variant_position, pv.is_default AS variant_is_default, pv.image AS variant_image,
        ${SKU_ROW_STOCK_SQL} AS sku_stock,
        ${WHOLE_PRODUCT_STOCK_SQL} AS whole_product_stock,
        ${SKU_EFFECTIVE_COST_SQL} AS effective_cost
      ${baseFrom}${whereSql}
      ORDER BY p.created_at DESC, pv.position ASC, pv.created_at ASC
      LIMIT ? OFFSET ?`,
      [...params, String(pageSize), String(offset)]
    );

    const data = ((rows as Array<Record<string, unknown>>) || []).map((row) => {
      const normalized = normalizeAdminProductRow(row) as Record<string, unknown>;
      const variantId = row.variant_id ? String(row.variant_id) : null;
      const productId = String(row.id || "");
      const price = Number(variantId && row.variant_price !== null && row.variant_price !== undefined ? row.variant_price : row.price ?? 0);
      const compareAtPrice = variantId && row.variant_compare_at_price !== null && row.variant_compare_at_price !== undefined
        ? Number(row.variant_compare_at_price)
        : (row.compare_at_price !== null && row.compare_at_price !== undefined ? Number(row.compare_at_price) : null);
      const effectiveCost = toPositiveNumberOrNull(row.effective_cost);
      const variantLabel = [row.variant_title, row.variant_option1, row.variant_option2, row.variant_option3]
        .map((v) => String(v || "").trim())
        .filter(Boolean)[0] || null;
      const sku = row.variant_sku ? String(row.variant_sku) : null;
      const barcode = row.variant_barcode
        ? String(row.variant_barcode)
        : (row.barcode ? String(row.barcode) : null);

      return {
        ...normalized,
        id: variantId || productId,
        sku_key: variantId ? `${productId}:${variantId}` : productId,
        product_id: productId,
        variant_id: variantId,
        product_title: String(row.title || row.title_en || ""),
        variant_title: row.variant_title ? String(row.variant_title) : variantLabel,
        option1: row.variant_option1 ? String(row.variant_option1) : null,
        option2: row.variant_option2 ? String(row.variant_option2) : null,
        option3: row.variant_option3 ? String(row.variant_option3) : null,
        sku,
        barcode,
        product_barcode: row.barcode ? String(row.barcode) : null,
        price,
        compare_at_price: compareAtPrice,
        cost: effectiveCost,
        cost_price: effectiveCost !== null ? String(effectiveCost) : (row.cost_price ? String(row.cost_price) : undefined),
        margin_percent: computeMarginPercent(price, effectiveCost),
        stock: Number(row.sku_stock || 0),
        whole_product_stock: Number(row.whole_product_stock || 0),
        image_key: row.variant_image ? String(row.variant_image) : (row.image_key ? String(row.image_key) : undefined),
      };
    });

    return {
      data,
      total,
      page,
      pageSize,
      granularity: "sku" as const,
      viewCounts,
      error: null,
    };
  } catch (error) {
    return { data: [], error };
  }
}

export async function listAdminProducts(options: AdminProductFilters = {}): Promise<AdminCatalogListResult> {
  try {
    if (options.granularity === "sku") {
      return listAdminProductSkus(options);
    }

    const { page, pageSize, offset } = normalizePagination(options);

    if (IS_DEMO_MODE) {
      const base = queryMockProducts(options);
      return { ...base, granularity: "product" };
    }

    const { whereSql, params } = buildAdminCatalogWhere(options, true, PRODUCT_VIEW_CONDITIONS);
    await maybePublishDueProducts().catch(() => {});
    const viewCounts = await getProductViewCounts().catch(error => {
      console.error("[products] View statistics unavailable", error);
      return null;
    });

    const [countRows] = await db.$client.execute(
      `SELECT COUNT(*) as total FROM products p${whereSql}`,
      params
    );
    const total = Number(((countRows as Array<{ total?: number | string }>)[0]?.total) || 0);
    const [rows] = await db.$client.execute(
      'SELECT p.*, c.id as category_ref_id, c.name as category_name, c.name_en as category_name_en, c.type as category_type FROM products p ' +
      `LEFT JOIN categories c ON p.category_id = c.id${whereSql} ORDER BY p.created_at DESC LIMIT ? OFFSET ?`,
      // LIMIT/OFFSET 必须以字符串绑定:mysql2 把 JS number 编码为 DOUBLE,部分 MySQL 版本拒收
      [...params, String(pageSize), String(offset)]
    );
    const enriched = await enrichAdminProductRows(
      (rows as Record<string, unknown>[]) || [],
      options.search,
    );
    return {
      data: enriched,
      total,
      page,
      pageSize,
      granularity: "product" as const,
      viewCounts,
      error: null,
    };
  } catch (error) {
    if (IS_DEMO_MODE) return { data: MOCK_PRODUCTS, viewCounts: calculateMockViewCounts(MOCK_PRODUCTS), error: null };
    return { data: [], error };
  }
}

export async function createProduct(input: Record<string, unknown>) {
  try {
    if (IS_DEMO_MODE) {
      const newProduct = { id: `prod-${Date.now()}`, ...input, created_at: new Date().toISOString(), category_name: '' };
      MOCK_PRODUCTS.unshift(newProduct as MockProduct);
      return newProduct;
    }
    const id = randomUUID();
    await db.insert(products).values({ id, ...input } as typeof products.$inferInsert);
    const [data] = await db.select().from(products).where(eq(products.id, id)).limit(1);

    // 自动初始化 inventory 行（幂等：先查重，避免重复插入）
    try {
      const existing = await db.select().from(inventory)
        .where(and(eq(inventory.product_id, id), isNull(inventory.warehouse_id), isNull(inventory.variant_id)))
        .limit(1);
      if (existing.length === 0) {
        await db.insert(inventory).values({
          id: randomUUID(),
          product_id: id,
          stock: 0,
          low_stock_threshold: 10,
        } as typeof inventory.$inferInsert);
      }
    } catch { /* inventory init 失败不阻塞商品创建 */ }

    return data;
  } catch (error) {
    throw error;
  }
}

export async function updateProduct(id: string, input: Record<string, unknown>) {
  try {
    if (IS_DEMO_MODE) {
      const idx = MOCK_PRODUCTS.findIndex((p) => p.id === id);
      if (idx !== -1) Object.assign(MOCK_PRODUCTS[idx], input);
      return MOCK_PRODUCTS[idx] || null;
    }
    const updateData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (value !== undefined) updateData[key] = value;
    }
    await db.update(products).set(updateData as Partial<typeof products.$inferInsert>).where(eq(products.id, id));
    const [data] = await db.select().from(products).where(eq(products.id, id)).limit(1);
    return data;
  } catch (error) {
    throw error;
  }
}

function chunkIds(ids: string[], size = 500): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

function uniqueProductIds(ids: string[]) {
  return Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
}

function uniqueTags(values: string[]) {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const tag = value.trim();
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
  }
  return result;
}

function parseTags(value: unknown) {
  return uniqueTags(String(value || "").split(/[,，\n]/));
}

export function mergeTags(current: unknown, update: NonNullable<BulkCatalogUpdate["tags"]>) {
  const existing = parseTags(current);
  const incoming = uniqueTags(update.values);
  if (update.mode === "replace") return incoming.join(",");
  if (update.mode === "add") return uniqueTags([...existing, ...incoming]).join(",");

  const removeSet = new Set(incoming.map((tag) => tag.toLowerCase()));
  return existing.filter((tag) => !removeSet.has(tag.toLowerCase())).join(",");
}

export async function bulkUpdateProductsStatus(ids: string[], status: string) {
  const uniqueIds = uniqueProductIds(ids);
  if (uniqueIds.length === 0) return { updated: 0 };

  try {
    if (IS_DEMO_MODE) {
      for (const id of uniqueIds) {
        const product = MOCK_PRODUCTS.find((p) => p.id === id);
        if (product) product.status = status;
      }
      return { updated: uniqueIds.length };
    }

    const now = new Date();
    const idChunks = chunkIds(uniqueIds, 500);

    return await db.transaction(async (tx) => {
      if (status === "active") {
        const targetProducts: Array<typeof products.$inferSelect> = [];
        const variantRows: Array<{ product_id: string; cost: string | null; price: string | null }> = [];
        const imageCounts: Array<{ product_id: string; cnt: number }> = [];

        for (const chunk of idChunks) {
          const [chunkProducts, chunkVariants, chunkImages] = await Promise.all([
            tx.select().from(products).where(inArray(products.id, chunk)),
            tx
              .select({
                product_id: productVariants.product_id,
                cost: productVariants.cost,
                price: productVariants.price,
              })
              .from(productVariants)
              .where(inArray(productVariants.product_id, chunk)),
            tx
              .select({
                product_id: productImages.product_id,
                cnt: sql<number>`COUNT(*)`,
              })
              .from(productImages)
              .where(inArray(productImages.product_id, chunk))
              .groupBy(productImages.product_id),
          ]);
          targetProducts.push(...chunkProducts);
          variantRows.push(...chunkVariants);
          imageCounts.push(...chunkImages);
        }

        const variantsByProduct = new Map<string, Array<{ cost?: unknown; price?: unknown }>>();
        for (const row of variantRows) {
          const bucket = variantsByProduct.get(row.product_id) ?? [];
          bucket.push({ cost: row.cost, price: row.price });
          variantsByProduct.set(row.product_id, bucket);
        }
        const galleryByProduct = new Map<string, number>(
          imageCounts.map((row) => [row.product_id, Number(row.cnt || 0)]),
        );

        const blocked: Array<{ id: string; title: string; missing: string[] }> = [];
        for (const p of targetProducts) {
          const readiness = evaluateProductPublishReadiness({
            product: p,
            variants: variantsByProduct.get(p.id) ?? [],
            galleryCount: galleryByProduct.get(p.id) ?? 0,
          });
          if (!readiness.ready) {
            blocked.push({ id: p.id, title: p.title, missing: readiness.missing });
          }
        }

        if (blocked.length > 0) {
          const summary = blocked
            .slice(0, 5)
            .map((b) => `${b.title || b.id} (${b.missing.join(", ")})`)
            .join("; ");
          throw new AppError(
            `${API_MESSAGES.productNotReadyToPublish}: ${summary}`,
            400,
            "PUBLISH_READINESS_FAILED",
            { details: { blocked } },
          );
        }

        for (const chunk of idChunks) {
          await tx
            .update(products)
            .set({
              status: "active",
              publish_status: "published",
              published_at: sql`COALESCE(${products.published_at}, ${now})`,
              scheduled_publish_at: null,
              archived_at: null,
              updated_at: now,
            } as unknown as Partial<typeof products.$inferInsert>)
            .where(inArray(products.id, chunk));
        }

        return { updated: targetProducts.length };
      }

      for (const chunk of idChunks) {
        await tx
          .update(products)
          .set({
            status,
            publish_status: sql`CASE WHEN ${products.publish_status} = 'archived' THEN 'archived' ELSE 'draft' END`,
            scheduled_publish_at: null,
            updated_at: now,
          } as unknown as Partial<typeof products.$inferInsert>)
          .where(inArray(products.id, chunk));
      }

      return { updated: uniqueIds.length };
    });
  } catch (error) {
    throw error;
  }
}

export async function bulkUpdateProductsCatalog(ids: string[], input: BulkCatalogUpdate) {
  const uniqueIds = uniqueProductIds(ids);
  if (uniqueIds.length === 0) return { updated: 0 };

  try {
    if (IS_DEMO_MODE) {
      for (const id of uniqueIds) {
        const product = MOCK_PRODUCTS.find((p) => p.id === id);
        if (!product) continue;
        if (input.category_id !== undefined) product.category_id = input.category_id;
        if (input.vendor !== undefined) product.vendor = input.vendor;
        if (input.collection !== undefined) product.collection = input.collection;
        if (input.tags) product.tags = mergeTags(product.tags, input.tags);
      }
      return { updated: uniqueIds.length };
    }

    const commonUpdate: Partial<typeof products.$inferInsert> = { updated_at: new Date() };
    let hasCommonUpdate = false;
    if (input.category_id !== undefined) {
      commonUpdate.category_id = input.category_id;
      hasCommonUpdate = true;
    }
    if (input.vendor !== undefined) {
      commonUpdate.vendor = input.vendor;
      hasCommonUpdate = true;
    }
    if (input.collection !== undefined) {
      commonUpdate.collection = input.collection;
      hasCommonUpdate = true;
    }

    await db.transaction(async (tx) => {
      const idChunks = chunkIds(uniqueIds, 500);
      if (hasCommonUpdate) {
        for (const chunk of idChunks) {
          await tx.update(products).set(commonUpdate).where(inArray(products.id, chunk));
        }
      }

      if (input.tags) {
        for (const chunk of idChunks) {
          const rows = await tx
            .select({ id: products.id, tags: products.tags })
            .from(products)
            .where(inArray(products.id, chunk));

          for (const row of rows) {
            await tx.update(products)
              .set({ tags: mergeTags(row.tags, input.tags), updated_at: new Date() } as Partial<typeof products.$inferInsert>)
              .where(eq(products.id, row.id));
          }
        }
      }
    });

    return { updated: uniqueIds.length };
  } catch (error) {
    throw error;
  }
}

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function assertProductsDeletableAndCleanupWithTx(tx: DbTransaction, ids: string[]) {
  if (ids.length === 0) return;

  for (const chunk of chunkIds(ids, 500)) {
    const [orderRef, transferRef, poRef, receiptRef, stockRef] = await Promise.all([
      tx
        .select({ product_id: orderItems.product_id })
        .from(orderItems)
        .where(inArray(orderItems.product_id, chunk))
        .limit(1),
      tx
        .select({ product_id: transferItems.product_id })
        .from(transferItems)
        .where(inArray(transferItems.product_id, chunk))
        .limit(1),
      tx
        .select({ product_id: posPurchaseOrderItems.product_id })
        .from(posPurchaseOrderItems)
        .where(inArray(posPurchaseOrderItems.product_id, chunk))
        .limit(1),
      tx
        .select({ product_id: posPurchaseReceiptItems.product_id })
        .from(posPurchaseReceiptItems)
        .where(inArray(posPurchaseReceiptItems.product_id, chunk))
        .limit(1),
      tx
        .select({ product_id: inventory.product_id })
        .from(inventory)
        .where(and(inArray(inventory.product_id, chunk), sql`${inventory.stock} <> 0`))
        .limit(1),
    ]);

    if (orderRef.length > 0) {
      throw new ConflictError(
        "Cannot delete product(s) referenced by existing orders. Archive them instead.",
        "PRODUCT_IN_USE",
        { product_id: orderRef[0].product_id, reference: "order_items" },
      );
    }
    if (transferRef.length > 0) {
      throw new ConflictError(
        "Cannot delete product(s) referenced by stock transfers. Archive them instead.",
        "PRODUCT_IN_USE",
        { product_id: transferRef[0].product_id, reference: "transfer_items" },
      );
    }
    if (poRef.length > 0 || receiptRef.length > 0) {
      throw new ConflictError(
        "Cannot delete product(s) referenced by purchase orders or receipts. Archive them instead.",
        "PRODUCT_IN_USE",
        {
          product_id: poRef[0]?.product_id ?? receiptRef[0]?.product_id,
          reference: poRef.length > 0 ? "pos_purchase_order_items" : "pos_purchase_receipt_items",
        },
      );
    }
    if (stockRef.length > 0) {
      throw new ConflictError(
        "Cannot delete product(s) with non-zero inventory stock. Adjust stock to 0 or archive instead.",
        "PRODUCT_HAS_STOCK",
        { product_id: stockRef[0].product_id, reference: "inventory" },
      );
    }
  }

  for (const chunk of chunkIds(ids, 500)) {
    const [variantRows, imageRows] = await Promise.all([
      tx
        .select({ id: productVariants.id })
        .from(productVariants)
        .where(inArray(productVariants.product_id, chunk)),
      tx
        .select({ id: productImages.id })
        .from(productImages)
        .where(inArray(productImages.product_id, chunk)),
    ]);

    const variantIds = variantRows.map((row) => row.id);
    const imageIds = imageRows.map((row) => row.id);

    await tx
      .delete(externalSourceMappings)
      .where(
        and(
          eq(externalSourceMappings.local_table, "products"),
          inArray(externalSourceMappings.local_id, chunk),
        ),
      );

    for (const vChunk of chunkIds(variantIds, 500)) {
      await tx
        .delete(externalSourceMappings)
        .where(
          and(
            eq(externalSourceMappings.local_table, "product_variants"),
            inArray(externalSourceMappings.local_id, vChunk),
          ),
        );
    }

    for (const imgChunk of chunkIds(imageIds, 500)) {
      await tx
        .delete(externalSourceMappings)
        .where(
          and(
            eq(externalSourceMappings.local_table, "product_images"),
            inArray(externalSourceMappings.local_id, imgChunk),
          ),
        );
    }

    await tx.delete(products).where(inArray(products.id, chunk));
  }
}

export async function deleteProduct(id: string) {
  try {
    if (IS_DEMO_MODE) {
      const idx = MOCK_PRODUCTS.findIndex((p) => p.id === id);
      if (idx !== -1) MOCK_PRODUCTS.splice(idx, 1);
      return;
    }
    await db.transaction(async (tx) => {
      await assertProductsDeletableAndCleanupWithTx(tx, [id]);
    });
  } catch (error) {
    throw error;
  }
}

export async function bulkDeleteProducts(ids: string[]) {
  const uniqueIds = uniqueProductIds(ids);
  if (uniqueIds.length === 0) return { deleted: 0 };

  try {
    if (IS_DEMO_MODE) {
      for (const id of uniqueIds) {
        const idx = MOCK_PRODUCTS.findIndex((p) => p.id === id);
        if (idx !== -1) MOCK_PRODUCTS.splice(idx, 1);
      }
      return { deleted: uniqueIds.length };
    }

    await db.transaction(async (tx) => {
      await assertProductsDeletableAndCleanupWithTx(tx, uniqueIds);
    });
    return { deleted: uniqueIds.length };
  } catch (error) {
    throw error;
  }
}
