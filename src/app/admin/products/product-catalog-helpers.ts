import { PRODUCT_TYPE_DEFS, type ApiProductType } from "@/config/product-types";
import { apiFetch } from "@/lib/client-api";
import {
  extractApiErrorMessage,
  mapCatalogViewForQuery,
  type ProductFormData,
  type ProductImageItem,
  type ProductStockAdjustmentPayload,
  type ProductVariant,
} from "./product-editor-state";

export interface Category {
  id: string;
  name: string;
  name_en: string;
  type: string;
}

interface MatchedVariantPreview {
  id: string;
  title: string | null;
  sku: string | null;
  barcode: string | null;
  price: number;
  cost: number | null;
  margin_percent: number | null;
  stock: number;
}

export interface Product {
  id: string;
  sku_key?: string;
  product_id?: string;
  variant_id?: string | null;
  product_title?: string;
  variant_title?: string | null;
  sku?: string | null;
  product_barcode?: string | null;
  title: string;
  title_en: string;
  title_pt: string;
  description: string;
  description_en: string;
  description_pt: string;
  price: number | string;
  compare_at_price?: number | string | null;
  cost_price?: string;
  attribute_unit?: string;
  cost?: number | null;
  margin_percent?: number | null;
  stock?: number;
  whole_product_stock?: number;
  total_stock?: number;
  variant_count?: number;
  out_of_stock_variant_count?: number;
  missing_cost_variant_count?: number;
  effective_cost_min?: number | null;
  effective_cost_max?: number | null;
  margin_min?: number | null;
  margin_max?: number | null;
  matched_variants?: MatchedVariantPreview[];
  category_id: string;
  type: string;
  status: string;
  publish_status?: string | null;
  scheduled_publish_at?: string | null;
  duration: string | null;
  delivery_method: string | null;
  meta_title?: string;
  meta_description?: string;
  meta_title_pt?: string;
  meta_description_pt?: string;
  barcode?: string | null;
  vendor?: string | null;
  collection?: string | null;
  tags?: string | null;
  image_key?: string;
  categories: Category | null;
}

export interface ProductSelectionControls {
  visibleIds: string[];
  allVisibleSelected: boolean;
  isSelected: (id: string) => boolean;
  onToggleOne: (id: string) => void;
  onToggleVisible: () => void;
}

export interface SavedViewItem {
  id: string;
  name: string;
  filters: {
    search?: string;
    type?: string;
    status?: string;
    view?: string;
    category_id?: string;
    supplier_id?: string;
    granularity?: CatalogGranularity;
  };
}

interface BulkSkuPreviewRow {
  row_id: string;
  product_id: string;
  variant_id: string | null;
  product_title: string;
  variant_title: string | null;
  sku: string | null;
  current_price: number;
  next_price: number;
  current_cost: number | null;
  next_cost: number | null;
  current_category_name: string | null;
  next_category_name: string | null;
  changed: boolean;
}

export interface BulkSkuPreviewResponse {
  total_skus: number;
  changed_skus: number;
  affected_product_count: number;
  warnings: string[];
  preview_rows: BulkSkuPreviewRow[];
}

export interface LocationInventoryRow {
  id: string;
  product_id: string;
  variant_id?: string | null;
  store_id?: string | null;
  warehouse_id?: string | null;
  stock: number;
  location_label?: string;
  variants?: { id: string; title?: string | null; sku?: string | null } | null;
}

export interface LocationTarget {
  key: string;
  label: string;
  warehouse_id: string | null;
  store_id: string | null;
}

export interface InventoryDraft {
  targetStock: string;
  note: string;
  idemKey: string;
}

export interface SupplierQuoteRow {
  id: string;
  supplier_id: string;
  supplier_name: string;
  supplier_code: string;
  variant_id: string | null;
  variant_title: string | null;
  variant_sku: string | null;
  supplier_sku: string | null;
  purchase_unit: string;
  pack_size: number;
  moq: number;
  unit_price: string;
  base_unit_price: number;
  currency: string;
  is_preferred: boolean;
  is_lowest_price: boolean;
  is_effective?: boolean;
  effective_from?: string;
}

export interface ActiveSupplierOption {
  id: string;
  code: string;
  name: string;
}

export interface SupplierQuoteDraft {
  supplier_id: string;
  variant_id: string;
  supplier_sku: string;
  purchase_unit: string;
  pack_size: string;
  moq: string;
  unit_price: string;
  currency: string;
  is_preferred: boolean;
}

export interface QuickPriceTarget {
  productId: string;
  variantId: string | null;
  label: string;
}

export type BulkTagMode = "add" | "remove" | "replace";
export type BulkRuleMode =
  | "none" | "set" | "increase_percent" | "decrease_percent" | "increase_fixed" | "decrease_fixed";
export type CatalogGranularity = "product" | "sku";
export type ProductViewKey =
  | "all" | "active" | "inactive" | "sold" | "draft" | "in_review" | "scheduled" | "archived"
  | "needs_media" | "needs_seo" | "missing_cost" | "variant_out_of_stock"
  | "whole_out_of_stock" | "out_of_stock" | "needs_pt";
export type ProductViewCounts = Record<ProductViewKey, number>;

export const KEEP_CATEGORY_VALUE = "__keep__";

export const EMPTY_VARIANT: ProductVariant = {
  title: "", sku: "", barcode: "", price: "", compare_at_price: "", cost: "",
  stock: "0", weight: "", weight_unit: "kg", option1: "", option2: "", option3: "",
  is_default: false, image: "",
};

export const EMPTY_PRODUCT_IMAGE: ProductImageItem = {
  src: "", original_url: "", alt: "", variant_id: "", position: 1, mirror_status: "skipped",
};

export const DEFAULT_QUOTE_DRAFT: SupplierQuoteDraft = {
  supplier_id: "", variant_id: "__default__", supplier_sku: "", purchase_unit: "box",
  pack_size: "12", moq: "1", unit_price: "", currency: "MZN", is_preferred: false,
};

export interface NewStockAdjustDraft {
  locationKey: string;
  variantId: string;
  targetStock: string;
  note: string;
  idemKey: string;
}

export const DEFAULT_NEW_ADJUST: NewStockAdjustDraft = {
  locationKey: "", variantId: "__default__", targetStock: "", note: "", idemKey: "",
};

export function createProductEditorResetState() {
  return {
    locationInventoryRows: [] as LocationInventoryRow[],
    inventoryDrafts: {} as Record<string, InventoryDraft>,
    newAdjust: { ...DEFAULT_NEW_ADJUST },
    supplierQuotes: [] as SupplierQuoteRow[],
    quoteDraft: { ...DEFAULT_QUOTE_DRAFT },
  };
}

export function buildSupplierQuoteCreatePayload(params: {
  quoteDraft: SupplierQuoteDraft;
  hasVariants: boolean;
  variants: ProductVariant[];
}) {
  const allowedVariantIds = new Set(
    params.hasVariants
      ? params.variants.map((v) => v.id).filter((id): id is string => Boolean(id))
      : [],
  );
  const rawVariantId = params.quoteDraft.variant_id;
  const variant_id =
    rawVariantId && rawVariantId !== "__default__" && allowedVariantIds.has(rawVariantId)
      ? rawVariantId
      : null;
  return {
    supplier_id: params.quoteDraft.supplier_id,
    variant_id,
    supplier_sku: params.quoteDraft.supplier_sku || null,
    purchase_unit: params.quoteDraft.purchase_unit || "unit",
    pack_size: Number(params.quoteDraft.pack_size || 1),
    moq: Number(params.quoteDraft.moq || 1),
    unit_price: Number(params.quoteDraft.unit_price),
    currency: params.quoteDraft.currency || "MZN",
    is_preferred: params.quoteDraft.is_preferred,
  };
}

export const PUBLISH_STATUS_LABEL_KEYS: Record<string, string> = {
  draft: "products.lifecycle_draft",
  in_review: "products.lifecycle_in_review",
  scheduled: "products.lifecycle_scheduled",
  published: "products.lifecycle_published",
  archived: "products.lifecycle_archived",
};

export const PRODUCT_VIEWS: Array<{ key: ProductViewKey; labelKey: string; tone?: string }> = [
  { key: "all", labelKey: "products.view_all" },
  { key: "active", labelKey: "products.view_active", tone: "text-green-700" },
  { key: "draft", labelKey: "products.view_draft", tone: "text-gray-600" },
  { key: "in_review", labelKey: "products.view_in_review", tone: "text-indigo-700" },
  { key: "scheduled", labelKey: "products.view_scheduled", tone: "text-blue-700" },
  { key: "archived", labelKey: "products.view_archived", tone: "text-slate-600" },
  { key: "sold", labelKey: "products.view_sold", tone: "text-yellow-700" },
  { key: "needs_media", labelKey: "products.view_needs_media", tone: "text-red-700" },
  { key: "needs_seo", labelKey: "products.view_needs_seo", tone: "text-amber-700" },
  { key: "needs_pt", labelKey: "products.view_needs_pt", tone: "text-orange-700" },
  { key: "missing_cost", labelKey: "products.view_missing_cost", tone: "text-purple-700" },
  { key: "variant_out_of_stock", labelKey: "products.view_variant_out_of_stock", tone: "text-red-700" },
  { key: "whole_out_of_stock", labelKey: "products.view_whole_out_of_stock", tone: "text-red-800" },
];

export const DEFAULT_VIEW_COUNTS: ProductViewCounts = {
  all: 0, active: 0, inactive: 0, sold: 0, draft: 0, in_review: 0, scheduled: 0, archived: 0,
  needs_media: 0, needs_seo: 0, needs_pt: 0, missing_cost: 0,
  variant_out_of_stock: 0, whole_out_of_stock: 0, out_of_stock: 0,
};

export const TYPE_COLORS: Record<string, string> = {
  service: "bg-blue-100 text-blue-700",
  virtual: "bg-purple-100 text-purple-700",
  physical: "bg-amber-100 text-amber-700",
};

export const STATUS_COLORS: Record<string, string> = {
  active: "bg-green-100 text-green-700",
  inactive: "bg-gray-100 text-gray-700",
  sold: "bg-yellow-100 text-yellow-700",
};

export const FALLBACK_PRODUCT_TYPES: ApiProductType[] = PRODUCT_TYPE_DEFS.map((def) => ({
  ...def,
  id: `builtin-${def.code}`,
  is_builtin: true,
}));

export function createClientIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `idem-${Math.random().toString(36).slice(2, 12)}`;
}

export async function requestProductJson<T = Record<string, unknown>>(
  url: string,
  init: RequestInit | undefined,
  fallbackError: string,
): Promise<T> {
  const res = await apiFetch(url, init);
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || json.error) throw new Error(extractApiErrorMessage(json, fallbackError));
  return json as T;
}

export function productReadinessIssueKeys(product: Product): string[] {
  const issues: string[] = [];
  if (!product.image_key) issues.push("products.readiness_issue_media");
  if (!product.meta_title || !product.meta_description) issues.push("products.readiness_issue_seo");
  if (!product.title_pt || !product.description_pt) issues.push("products.readiness_issue_pt");
  const hasEffectiveCost =
    (product.cost_price && Number(product.cost_price) > 0) ||
    (product.effective_cost_min !== null &&
      product.effective_cost_min !== undefined &&
      product.effective_cost_min > 0 &&
      (product.missing_cost_variant_count ?? 0) === 0);
  if (!hasEffectiveCost) issues.push("products.readiness_issue_cost");
  return issues;
}

export function formReadinessIssueKeys(
  form: ProductFormData,
  hasVariants: boolean,
  variants: ProductVariant[],
  productImages: ProductImageItem[],
): string[] {
  const missing: string[] = [];
  if (!form.title_pt.trim() || !form.description_pt.trim()) missing.push("products.readiness_issue_pt");
  if (!form.meta_title.trim() || !form.meta_description.trim()) missing.push("products.readiness_issue_seo");
  const hasCost =
    Number(form.cost_price || 0) > 0 ||
    (hasVariants &&
      variants.length > 0 &&
      variants.every((v) => Number(v.cost || 0) > 0 || Number(form.cost_price || 0) > 0));
  if (!hasCost) missing.push("products.readiness_issue_cost");
  if (!form.image_key.trim() && productImages.length === 0) missing.push("products.readiness_issue_media");
  return missing;
}

export function formatRangeValue(
  min: number | null | undefined,
  max: number | null | undefined,
  formatter: (v: number) => string,
): string {
  if (min === null || min === undefined) return "—";
  if (max === null || max === undefined || Math.abs(max - min) < 0.005) return formatter(min);
  return `${formatter(min)}–${formatter(max)}`;
}

export function normalizeProductImagesForSave(images: ProductImageItem[]): ProductImageItem[] {
  return images
    .filter((image) => image.src.trim())
    .map((image, index) => ({ ...image, original_url: image.original_url || image.src, position: index + 1 }));
}

function splitTagInput(tagsText: string): string[] {
  return tagsText.split(/[,，\n]/).map((tag) => tag.trim()).filter(Boolean);
}

export function buildSelectionScopePayload(params: {
  forSkuAction: boolean;
  selectAllMatching: boolean;
  granularity: CatalogGranularity;
  excludedMatchingIds: Set<string>;
  selectedIds: Set<string>;
  selectedProductByRow: Map<string, string>;
  search: string;
  typeFilter: string;
  statusFilter: string;
  productView: ProductViewKey;
  categoryFilter: string;
  supplierFilter: string;
}) {
  const mappedView = mapCatalogViewForQuery(params.granularity, params.productView);
  if (params.selectAllMatching) {
    return {
      selection_mode: "matching" as const,
      granularity: params.granularity,
      excluded_ids: Array.from(params.excludedMatchingIds),
      filters: {
        search: params.search.trim() || undefined,
        type: params.typeFilter !== "all" ? params.typeFilter : undefined,
        status: params.statusFilter !== "all" ? params.statusFilter : undefined,
        view: mappedView !== "all" ? mappedView : undefined,
        category_id: params.categoryFilter !== "all" ? params.categoryFilter : undefined,
        supplier_id: params.supplierFilter !== "all" ? params.supplierFilter : undefined,
        granularity: params.granularity,
      },
    };
  }
  if (!params.forSkuAction && params.granularity === "sku") {
    const uniqueProductIds = Array.from(
      new Set(Array.from(params.selectedIds).map((id) => params.selectedProductByRow.get(id) || id)),
    );
    return { selection_mode: "explicit" as const, granularity: "product" as const, ids: uniqueProductIds };
  }
  return { selection_mode: "explicit" as const, granularity: params.granularity, ids: Array.from(params.selectedIds) };
}

export function buildBulkSkuRulesPayload(params: {
  priceMode: BulkRuleMode;
  priceValue: string;
  costMode: BulkRuleMode;
  costValue: string;
  categoryId: string;
  tagMode: "none" | BulkTagMode;
  tagsText: string;
}): Record<string, unknown> {
  const rules: Record<string, unknown> = {};
  if (params.priceMode !== "none") rules.price_rule = { mode: params.priceMode, value: Number(params.priceValue || 0) };
  if (params.costMode !== "none") rules.cost_rule = { mode: params.costMode, value: Number(params.costValue || 0) };
  if (params.categoryId !== KEEP_CATEGORY_VALUE) rules.category_id = params.categoryId;
  if (params.tagMode !== "none") rules.tags = { mode: params.tagMode, values: splitTagInput(params.tagsText) };
  return rules;
}

export function buildBulkCatalogPayload(params: {
  categoryId: string;
  vendorEnabled: boolean;
  vendor: string;
  collectionEnabled: boolean;
  collection: string;
  tagMode: BulkTagMode;
  tagsText: string;
}): { fields: Record<string, string | null>; tags?: { mode: BulkTagMode; values: string[] } } {
  const fields: Record<string, string | null> = {};
  if (params.categoryId !== KEEP_CATEGORY_VALUE) fields.category_id = params.categoryId;
  if (params.vendorEnabled) fields.vendor = params.vendor;
  if (params.collectionEnabled) fields.collection = params.collection;
  const tagValues = splitTagInput(params.tagsText);
  return { fields, tags: tagValues.length > 0 ? { mode: params.tagMode, values: tagValues } : undefined };
}

export function collectEditStockAdjustments(params: {
  locationInventoryRows: LocationInventoryRow[];
  inventoryDrafts: Record<string, InventoryDraft>;
  locationTargets: LocationTarget[];
  newAdjustLocationKey: string;
  newAdjustVariantId: string;
  newAdjustTargetStock: string;
  newAdjustNote: string;
  newAdjustIdemKey: string;
  hasVariants: boolean;
  variantsCount: number;
}): { adjustments: ProductStockAdjustmentPayload[]; errorKey?: string } {
  const adjustments: ProductStockAdjustmentPayload[] = [];

  for (const row of params.locationInventoryRows) {
    if (!row.warehouse_id && !row.store_id) continue;
    const draft = params.inventoryDrafts[row.id];
    if (!draft || draft.targetStock.trim() === "") continue;
    const targetNum = Number(draft.targetStock);
    if (!Number.isInteger(targetNum) || targetNum < 0) {
      return { adjustments: [], errorKey: "products.stock_non_negative_integer" };
    }
    if (targetNum !== row.stock) {
      adjustments.push({
        variant_id: row.variant_id || null,
        warehouse_id: row.warehouse_id || null,
        store_id: row.store_id || null,
        target_stock: targetNum,
        expected_stock: row.stock,
        note: draft.note.trim() || null,
        idempotency_key: draft.idemKey,
      });
    }
  }

  if (params.newAdjustLocationKey && params.newAdjustTargetStock.trim() !== "") {
    const loc = params.locationTargets.find((item) => item.key === params.newAdjustLocationKey);
    const targetNum = Number(params.newAdjustTargetStock);
    if (!loc) return { adjustments: [], errorKey: "inventory.location_required_hint" };
    if (!Number.isInteger(targetNum) || targetNum < 0) {
      return { adjustments: [], errorKey: "products.stock_non_negative_integer" };
    }
    if (params.hasVariants && params.variantsCount > 0 && params.newAdjustVariantId === "__default__") {
      return { adjustments: [], errorKey: "inventory.variant_required_hint" };
    }
    const newAdjustVariant =
      !params.hasVariants || params.variantsCount === 0 || params.newAdjustVariantId === "__default__"
        ? null
        : params.newAdjustVariantId;
    const existingLocRow = params.locationInventoryRows.find(
      (row) =>
        (row.variant_id || null) === newAdjustVariant &&
        (row.warehouse_id || null) === (loc.warehouse_id || null) &&
        (row.store_id || null) === (loc.store_id || null),
    );
    adjustments.push({
      variant_id: newAdjustVariant,
      warehouse_id: loc.warehouse_id,
      store_id: loc.store_id,
      target_stock: targetNum,
      expected_stock: existingLocRow ? existingLocRow.stock : 0,
      note: params.newAdjustNote.trim() || null,
      idempotency_key: params.newAdjustIdemKey || createClientIdempotencyKey(),
    });
  }

  return { adjustments };
}

export function collectCreateStockAdjustments(params: {
  productType: string;
  hasVariants: boolean;
  variants: ProductVariant[];
  locationTargets: LocationTarget[];
  createLocationKey: string;
  createSingleStock: string;
}): { adjustments: Array<ProductStockAdjustmentPayload & { variant_index?: number }>; errorKey?: string } {
  const adjustments: Array<ProductStockAdjustmentPayload & { variant_index?: number }> = [];
  if (params.productType !== "physical") return { adjustments };

  const selectedLoc = params.locationTargets.find((item) => item.key === params.createLocationKey) || null;
  const pushStock = (raw: string, target: { variant_index?: number; variant_id?: null }) => {
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 0) return "products.stock_non_negative_integer";
    if (num > 0 && !selectedLoc) return "inventory.location_required_hint";
    if (selectedLoc) {
      adjustments.push({
        ...target,
        warehouse_id: selectedLoc.warehouse_id,
        store_id: selectedLoc.store_id,
        target_stock: num,
        idempotency_key: createClientIdempotencyKey(),
      });
    }
    return undefined;
  };

  if (params.hasVariants && params.variants.length > 0) {
    for (let idx = 0; idx < params.variants.length; idx++) {
      const rawStock = params.variants[idx].stock.trim();
      if (!rawStock || rawStock === "0") continue;
      const err = pushStock(rawStock, { variant_index: idx });
      if (err) return { adjustments: [], errorKey: err };
    }
  } else if (params.createSingleStock.trim() !== "") {
    const err = pushStock(params.createSingleStock.trim(), { variant_id: null });
    if (err) return { adjustments: [], errorKey: err };
  }

  return { adjustments };
}

export function computeSyncedCostsFromQuotes(params: {
  supplierQuotes: SupplierQuoteRow[];
  hasVariants: boolean;
  variants: ProductVariant[];
}): { syncedCount: number; nextProductCost: string | null; nextVariants: ProductVariant[] } {
  const activeQuotes = params.supplierQuotes.filter((q) => q.is_effective !== false);
  if (activeQuotes.length === 0) {
    return { syncedCount: 0, nextProductCost: null, nextVariants: params.variants };
  }
  const pickBest = (list: SupplierQuoteRow[]) =>
    list.find((q) => q.is_preferred) ||
    [...list].sort((a, b) => a.base_unit_price - b.base_unit_price)[0] ||
    null;

  let syncedCount = 0;
  const productLevelQuotes = activeQuotes.filter((q) => !q.variant_id);
  const bestProductQuote = pickBest(productLevelQuotes) || pickBest(activeQuotes);

  const nextVariants =
    params.hasVariants && params.variants.length > 0
      ? params.variants.map((v) => {
          const matched = v.id
            ? pickBest(activeQuotes.filter((q) => q.variant_id === v.id)) || pickBest(productLevelQuotes)
            : bestProductQuote;
          if (!matched) return v;
          syncedCount += 1;
          return { ...v, cost: matched.base_unit_price.toFixed(2) };
        })
      : params.variants;

  const nextProductCost = bestProductQuote ? bestProductQuote.base_unit_price.toFixed(2) : null;
  if (nextProductCost !== null) syncedCount += 1;
  return { syncedCount, nextProductCost, nextVariants };
}
