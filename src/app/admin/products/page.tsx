"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useI18n } from "@/contexts/i18n-context";
import { translate, type Locale } from "@/i18n";
import { apiFetch } from "@/lib/client-api";
import { formatMoney } from "@/lib/format";
import { PageHeader, DataTable, FilterBar, ConfirmDialog, EntityTimelineCard, type ColumnDef } from "../_components";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Plus, PencilSimple, Trash, Upload, Download, Image as ImageIcon, Package, Power, Tag, X, ArrowsClockwise, WarningCircle, BookmarkSimple, Copy, CurrencyDollar, Printer,
} from "@phosphor-icons/react";
import Link from "next/link";
import { toast } from "sonner";
import { openPrintableBarcodeLabels } from "@/lib/barcode-label-print";
import { DeliveryMethodPicker } from "@/components/delivery-method-picker";
import { API_MESSAGES } from "@/lib/api-messages";
import type { ApiProductType } from "@/config/product-types";
import {
  DEFAULT_FORM,
  buildProductSaveRequest,
  extractApiErrorMessage,
  extractProductConflict,
  mapApiImagesToForm,
  mapApiVariantsToForm,
  mapCatalogViewForQuery,
  parseAdminProductsUrlParams,
  productToFormData,
  type ProductConflictDetails,
  type ProductFormData,
  type ProductImageItem,
  type ProductStockAdjustmentPayload,
  type ProductVariant,
  type SectionLoadState,
} from "./product-editor-state";

// ── Types ──
interface Category { id: string; name: string; name_en: string; type: string; }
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

interface Product {
  id: string;
  sku_key?: string;
  product_id?: string;
  variant_id?: string | null;
  product_title?: string;
  variant_title?: string | null;
  sku?: string | null;
  product_barcode?: string | null;
  title: string; title_en: string; title_pt: string; description: string;
  description_en: string; description_pt: string; price: number | string; compare_at_price?: number | string | null; cost_price?: string; attribute_unit?: string;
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
  category_id: string; type: string; status: string;
  publish_status?: string | null; scheduled_publish_at?: string | null;
  duration: string | null;
  delivery_method: string | null; meta_title?: string; meta_description?: string; meta_title_pt?: string; meta_description_pt?: string;
  barcode?: string | null; vendor?: string | null; collection?: string | null; tags?: string | null;
  image_key?: string; categories: Category | null;
}

const EMPTY_VARIANT: ProductVariant = {
  title: "",
  sku: "",
  barcode: "",
  price: "",
  compare_at_price: "",
  cost: "",
  stock: "0",
  weight: "",
  weight_unit: "kg",
  option1: "",
  option2: "",
  option3: "",
  is_default: false,
  image: "",
};

const EMPTY_PRODUCT_IMAGE: ProductImageItem = {
  src: "",
  original_url: "",
  alt: "",
  variant_id: "",
  position: 1,
  mirror_status: "skipped",
};

const KEEP_CATEGORY_VALUE = "__keep__";

const PUBLISH_STATUS_LABEL_KEYS: Record<string, string> = {
  draft: "products.lifecycle_draft",
  in_review: "products.lifecycle_in_review",
  scheduled: "products.lifecycle_scheduled",
  published: "products.lifecycle_published",
  archived: "products.lifecycle_archived",
};

function renderProductStatusCell(
  row: Product,
  statusColors: Record<string, string>,
  t: (key: string) => string,
) {
  const psLabelKey =
    row.publish_status && row.publish_status !== "published"
      ? PUBLISH_STATUS_LABEL_KEYS[row.publish_status]
      : undefined;
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Badge className={`text-xs font-medium ${statusColors[row.status] || "bg-gray-100"}`}>{row.status}</Badge>
      {psLabelKey && (
        <Badge
          variant="outline"
          className="text-[11px] font-normal text-muted-foreground"
          title={row.scheduled_publish_at ? new Date(row.scheduled_publish_at).toLocaleString() : undefined}
        >
          {t(psLabelKey)}
        </Badge>
      )}
    </div>
  );
}

type BulkTagMode = "add" | "remove" | "replace";
type ProductViewKey =
  | "all"
  | "active"
  | "inactive"
  | "sold"
  | "draft"
  | "in_review"
  | "scheduled"
  | "archived"
  | "needs_media"
  | "needs_seo"
  | "missing_cost"
  | "variant_out_of_stock"
  | "whole_out_of_stock"
  | "out_of_stock"
  | "needs_pt";
type CatalogGranularity = "product" | "sku";

type ProductViewCounts = Record<ProductViewKey, number>;

const PRODUCT_VIEWS: Array<{ key: ProductViewKey; label?: string; labelKey?: string; tone?: string }> = [
  { key: "all", label: "All" },
  { key: "active", label: "Active", tone: "text-green-700" },
  { key: "draft", labelKey: "products.view_draft", tone: "text-gray-600" },
  { key: "in_review", labelKey: "products.view_in_review", tone: "text-indigo-700" },
  { key: "scheduled", labelKey: "products.view_scheduled", tone: "text-blue-700" },
  { key: "archived", labelKey: "products.view_archived", tone: "text-slate-600" },
  { key: "sold", label: "Sold", tone: "text-yellow-700" },
  { key: "needs_media", label: "Missing media", tone: "text-red-700" },
  { key: "needs_seo", label: "Missing SEO", tone: "text-amber-700" },
  { key: "needs_pt", label: "Missing PT", tone: "text-orange-700" },
  { key: "missing_cost", label: "No cost", tone: "text-purple-700" },
  { key: "variant_out_of_stock", labelKey: "products.view_variant_out_of_stock", tone: "text-red-700" },
  { key: "whole_out_of_stock", labelKey: "products.view_whole_out_of_stock", tone: "text-red-800" },
];

const DEFAULT_VIEW_COUNTS: ProductViewCounts = {
  all: 0,
  active: 0,
  inactive: 0,
  sold: 0,
  draft: 0,
  in_review: 0,
  scheduled: 0,
  archived: 0,
  needs_media: 0,
  needs_seo: 0,
  needs_pt: 0,
  missing_cost: 0,
  variant_out_of_stock: 0,
  whole_out_of_stock: 0,
  out_of_stock: 0,
};

const typeColors: Record<string, string> = {
  service: "bg-blue-100 text-blue-700",
  virtual: "bg-purple-100 text-purple-700",
  physical: "bg-amber-100 text-amber-700",
};
const statusColors: Record<string, string> = {
  active: "bg-green-100 text-green-700",
  inactive: "bg-gray-100 text-gray-700",
  sold: "bg-yellow-100 text-yellow-700",
};

function createClientIdempotencyKey() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `idem-${Math.random().toString(36).slice(2, 12)}`;
}

function productReadinessIssues(product: Product) {
  const issues: string[] = [];
  if (!product.image_key) issues.push("Media");
  if (!product.meta_title || !product.meta_description) issues.push("SEO");
  if (!product.title_pt || !product.description_pt) issues.push("PT");
  const hasEffectiveCost = (product.cost_price && Number(product.cost_price) > 0)
    || (product.effective_cost_min !== null
      && product.effective_cost_min !== undefined
      && product.effective_cost_min > 0
      && (product.missing_cost_variant_count ?? 0) === 0);
  if (!hasEffectiveCost) issues.push("Cost");
  return issues;
}

function formatRangeValue(min: number | null | undefined, max: number | null | undefined, formatter: (v: number) => string) {
  if (min === null || min === undefined) return "—";
  if (max === null || max === undefined || Math.abs(max - min) < 0.005) return formatter(min);
  return `${formatter(min)}–${formatter(max)}`;
}

interface ProductSelectionControls {
  visibleIds: string[];
  allVisibleSelected: boolean;
  isSelected: (id: string) => boolean;
  onToggleOne: (id: string) => void;
  onToggleVisible: () => void;
}

interface SavedViewItem {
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

interface BulkSkuPreviewResponse {
  total_skus: number;
  changed_skus: number;
  affected_product_count: number;
  warnings: string[];
  preview_rows: BulkSkuPreviewRow[];
}

type BulkRuleMode = "none" | "set" | "increase_percent" | "decrease_percent" | "increase_fixed" | "decrease_fixed";

// ── Columns ──
function buildProductColumns(
  typeLabel: (code: string) => string,
  selection: ProductSelectionControls,
  t: (key: string) => string,
  locale: Locale,
  granularity: CatalogGranularity,
): ColumnDef<Product>[] {
  const selectColumn: ColumnDef<Product> = {
    id: "select",
    header: (
      <input
        type="checkbox"
        aria-label={t("products.select_all_page")}
        checked={selection.allVisibleSelected}
        disabled={selection.visibleIds.length === 0}
        onChange={selection.onToggleVisible}
        className="h-4 w-4 rounded border-gray-300"
      />
    ),
    className: "w-10",
    accessor: (r) => (
      <input
        type="checkbox"
        aria-label={`Select ${r.variant_title || r.title}`}
        checked={selection.isSelected(r.id)}
        onClick={(event) => event.stopPropagation()}
        onChange={() => selection.onToggleOne(r.id)}
        className="h-4 w-4 rounded border-gray-300"
      />
    ),
  };

  if (granularity === "sku") {
    return [
      selectColumn,
      {
        header: "Title",
        accessor: (r) => (
          <div>
            <div className="font-medium text-sm">{r.product_title || r.title}</div>
            <div className="text-[11px] text-gray-500">
              {r.categories?.name || "—"} {r.vendor ? `· ${r.vendor}` : ""}
            </div>
          </div>
        ),
      },
      {
        header: t("products.col_variant"),
        accessor: (r) => (
          <span className="text-sm">{r.variant_title || "—"}</span>
        ),
      },
      {
        header: t("products.col_sku"),
        accessor: (r) => (
          <div className="font-mono text-xs space-y-0.5">
            {r.sku && <div className="font-semibold text-gray-800">{r.sku}</div>}
            {(r.barcode || r.product_barcode) && (
              <div className="text-gray-500">{r.barcode || r.product_barcode}</div>
            )}
            {!r.sku && !r.barcode && !r.product_barcode && <span className="text-gray-400">—</span>}
          </div>
        ),
      },
      {
        header: "Price",
        accessor: (r) => (
          <div className="font-mono text-sm">
            <div>${formatMoney(r.price)}</div>
            {r.compare_at_price && Number(r.compare_at_price) > Number(r.price) && (
              <div className="text-[11px] text-gray-400 line-through">${formatMoney(r.compare_at_price)}</div>
            )}
          </div>
        ),
      },
      {
        header: t("products.col_cost"),
        accessor: (r) => (
          r.cost !== null && r.cost !== undefined
            ? <span className="font-mono text-xs">${formatMoney(r.cost)}</span>
            : <span className="text-xs text-gray-400">—</span>
        ),
      },
      {
        header: "Margin",
        accessor: (r) => {
          const margin = r.margin_percent;
          if (margin === null || margin === undefined) {
            return <span className="text-xs text-gray-400">—</span>;
          }
          return (
            <span className={`font-mono text-xs ${margin < 0 ? "text-red-600" : margin < 20 ? "text-amber-600" : "text-green-700"}`}>
              {margin.toFixed(0)}%
            </span>
          );
        },
      },
      {
        header: t("products.col_stock"),
        accessor: (r) => {
          const skuStock = Number(r.stock ?? 0);
          const wholeStock = Number(r.whole_product_stock ?? skuStock);
          return (
            <div className="text-xs space-y-0.5">
              <Badge variant={skuStock > 0 ? "secondary" : "destructive"} className="font-mono">
                {skuStock}
              </Badge>
              <div className="text-[11px] text-gray-500">
                {t("products.whole_stock_label")}: {wholeStock}
              </div>
            </div>
          );
        },
      },
      {
        header: "Status",
        accessor: (r) => renderProductStatusCell(r, statusColors, t),
      },
    ];
  }

  return [
  selectColumn,
  {
    header: "Title", accessor: (r) => (
      <div>
        <div className="font-medium text-sm">{r.title}</div>
        {(r.vendor || r.collection || r.barcode) && (
          <div className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-gray-400">
            {r.vendor && <span>{r.vendor}</span>}
            {r.collection && <span>{r.collection}</span>}
            {r.barcode && <span className="font-mono">{r.barcode}</span>}
          </div>
        )}
        {r.matched_variants && r.matched_variants.length > 0 && (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            <span className="text-[11px] text-blue-600">{t("products.matched_variants_label")}:</span>
            {r.matched_variants.slice(0, 4).map((mv) => (
              <Badge key={mv.id} variant="outline" className="text-[11px] font-mono">
                {[mv.title, mv.sku || mv.barcode].filter(Boolean).join(" · ")} ({mv.stock})
              </Badge>
            ))}
          </div>
        )}
      </div>
    ),
  },
  {
    header: "Price", accessor: (r) => (
      <div className="font-mono text-sm">
        <div>${formatMoney(r.price)}</div>
        {r.compare_at_price && Number(r.compare_at_price) > Number(r.price) && (
          <div className="text-[11px] text-gray-400 line-through">${formatMoney(r.compare_at_price)}</div>
        )}
      </div>
    ),
  },
  {
    header: "Margin", accessor: (r) => {
      if (r.margin_min !== null && r.margin_min !== undefined) {
        const marginText = formatRangeValue(r.margin_min, r.margin_max, (v) => `${v.toFixed(0)}%`);
        const costText = formatRangeValue(r.effective_cost_min, r.effective_cost_max, (v) => `$${formatMoney(v)}`);
        const cls = r.margin_min < 0 ? "text-red-600" : r.margin_min < 20 ? "text-amber-600" : "text-green-700";
        return (
          <div className="font-mono text-xs" title={costText}>
            <span className={cls}>{marginText}</span>
            <div className="text-[11px] text-gray-400">{costText}</div>
          </div>
        );
      }
      const price = Number(r.price);
      const cost = Number(r.cost_price);
      if (!r.cost_price || !Number.isFinite(cost) || cost <= 0 || !Number.isFinite(price) || price <= 0) {
        return <span className="text-xs text-gray-400">—</span>;
      }
      const margin = ((price - cost) / price) * 100;
      return (
        <span
          className={`font-mono text-xs ${margin < 0 ? "text-red-600" : margin < 20 ? "text-amber-600" : "text-green-700"}`}
          title={`成本 $${formatMoney(r.cost_price)}`}
        >
          {margin.toFixed(0)}%
        </span>
      );
    },
  },
  {
    header: t("products.col_stock"),
    accessor: (r) => {
      const totalStock = Number(r.total_stock ?? 0);
      const oosVariants = Number(r.out_of_stock_variant_count ?? 0);
      return (
        <div className="text-xs space-y-0.5">
          <Badge variant={totalStock > 0 ? "secondary" : "destructive"} className="font-mono">
            {totalStock}
          </Badge>
          {oosVariants > 0 && (r.variant_count ?? 0) > 1 && totalStock > 0 && (
            <div className="text-[11px] text-amber-700">
              {translate(locale, "products.variant_oos_badge", { count: oosVariants })}
            </div>
          )}
        </div>
      );
    },
  },
  {
    header: "Readiness", accessor: (r) => {
      const issues = productReadinessIssues(r);
      if (issues.length === 0) {
        return <Badge className="bg-green-50 text-green-700">Ready</Badge>;
      }
      return (
        <div className="flex flex-wrap gap-1">
          {issues.map((issue) => (
            <Badge key={issue} variant="outline" className="border-amber-200 bg-amber-50 text-amber-700">
              {issue}
            </Badge>
          ))}
        </div>
      );
    },
  },
  {
    header: "Category", accessor: (r) => (
      <span className="text-xs text-gray-500">{r.categories?.name || "—"}</span>
    ),
  },
  {
    header: "Type", accessor: (r) => (
      <Badge className={`text-xs font-medium ${typeColors[r.type] || "bg-gray-100"}`}>{typeLabel(r.type)}</Badge>
    ),
  },
  {
    header: "Status", accessor: (r) => renderProductStatusCell(r, statusColors, t),
  },
  ];
}

function ProductsUrlSync({
  onSync,
}: {
  onSync: (parsed: ReturnType<typeof parseAdminProductsUrlParams>) => void;
}) {
  const searchParams = useSearchParams();
  const searchString = searchParams.toString();
  useEffect(() => {
    onSync(parseAdminProductsUrlParams(searchString));
  }, [searchString, onSync]);
  return null;
}

export default function AdminProductsPage() {
  const { t, locale } = useI18n();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [categories, setCategories] = useState<Category[]>([]);
  const [productTypes, setProductTypes] = useState<ApiProductType[]>([]);
  const [search, setSearch] = useState("");
  const [granularity, setGranularity] = useState<CatalogGranularity>("product");
  const [productView, setProductView] = useState<ProductViewKey>("all");
  const [savedViews, setSavedViews] = useState<SavedViewItem[]>([]);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [saveViewName, setSaveViewName] = useState("");
  const [savingView, setSavingView] = useState(false);
  const [viewCounts, setViewCounts] = useState<ProductViewCounts>(DEFAULT_VIEW_COUNTS);
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [supplierFilter, setSupplierFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const pageSize = 20;
  const lastEditParamRef = useRef<string | null>(null);
  const openEditRef = useRef<((p?: Product) => void) | null>(null);
  const [pendingEditId, setPendingEditId] = useState<string | null>(null);

  const applyUrlParams = useCallback((parsed: ReturnType<typeof parseAdminProductsUrlParams>) => {
    let filterChanged = false;
    if (parsed.view && Object.prototype.hasOwnProperty.call(DEFAULT_VIEW_COUNTS, parsed.view)) {
      setProductView(parsed.view as ProductViewKey);
      filterChanged = true;
    }
    if (parsed.search !== undefined) {
      setSearch(parsed.search);
      filterChanged = true;
    }
    if (parsed.granularity) {
      setGranularity(parsed.granularity);
      filterChanged = true;
    }
    if (parsed.type) {
      setTypeFilter(parsed.type);
      filterChanged = true;
    }
    if (parsed.status) {
      setStatusFilter(parsed.status);
      filterChanged = true;
    }
    if (parsed.category_id) {
      setCategoryFilter(parsed.category_id);
      filterChanged = true;
    }
    if (parsed.supplier_id) {
      setSupplierFilter(parsed.supplier_id);
      filterChanged = true;
    }
    if (filterChanged) {
      setPage(1);
    }
    if (parsed.edit && lastEditParamRef.current !== parsed.edit) {
      lastEditParamRef.current = parsed.edit;
      setPendingEditId(parsed.edit);
    }
  }, []);

  // Delete state
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedProductByRow, setSelectedProductByRow] = useState<Map<string, string>>(new Map());
  const [selectAllMatching, setSelectAllMatching] = useState(false);
  const [excludedMatchingIds, setExcludedMatchingIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkCatalogOpen, setBulkCatalogOpen] = useState(false);
  const [bulkSkuOpen, setBulkSkuOpen] = useState(false);
  const [bulkSkuPriceMode, setBulkSkuPriceMode] = useState<BulkRuleMode>("none");
  const [bulkSkuPriceValue, setBulkSkuPriceValue] = useState("");
  const [bulkSkuCostMode, setBulkSkuCostMode] = useState<BulkRuleMode>("none");
  const [bulkSkuCostValue, setBulkSkuCostValue] = useState("");
  const [bulkSkuCategoryId, setBulkSkuCategoryId] = useState(KEEP_CATEGORY_VALUE);
  const [bulkSkuTagMode, setBulkSkuTagMode] = useState<"none" | BulkTagMode>("none");
  const [bulkSkuTags, setBulkSkuTags] = useState("");
  const [bulkSkuPreview, setBulkSkuPreview] = useState<BulkSkuPreviewResponse | null>(null);
  const [bulkSkuBusy, setBulkSkuBusy] = useState(false);
  const [bulkCategoryId, setBulkCategoryId] = useState(KEEP_CATEGORY_VALUE);
  const [bulkVendorEnabled, setBulkVendorEnabled] = useState(false);
  const [bulkVendor, setBulkVendor] = useState("");
  const [bulkCollectionEnabled, setBulkCollectionEnabled] = useState(false);
  const [bulkCollection, setBulkCollection] = useState("");
  const [bulkTagMode, setBulkTagMode] = useState<BulkTagMode>("add");
  const [bulkTags, setBulkTags] = useState("");

  // Edit state
  const [editOpen, setEditOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Product | null>(null);
  const [archiveRedirectTo, setArchiveRedirectTo] = useState("");
  const [form, setForm] = useState<ProductFormData>(DEFAULT_FORM);
  const [initialForm, setInitialForm] = useState<ProductFormData | null>(null);
  const [variants, setVariants] = useState<ProductVariant[]>([]);
  const [initialVariants, setInitialVariants] = useState<ProductVariant[]>([]);
  const [productImages, setProductImages] = useState<ProductImageItem[]>([]);
  const [initialImages, setInitialImages] = useState<ProductImageItem[]>([]);
  const [hasVariants, setHasVariants] = useState(false);  // 多规格开关
  const [initialHasVariants, setInitialHasVariants] = useState(false);
  const [basicLoadState, setBasicLoadState] = useState<SectionLoadState>("idle");
  const [basicLoadError, setBasicLoadError] = useState<string | null>(null);
  const [variantsLoadState, setVariantsLoadState] = useState<SectionLoadState>("idle");
  const [variantsLoadError, setVariantsLoadError] = useState<string | null>(null);
  const [imagesLoadState, setImagesLoadState] = useState<SectionLoadState>("idle");
  const [imagesLoadError, setImagesLoadError] = useState<string | null>(null);
  const [conflictState, setConflictState] = useState<ProductConflictDetails | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [variantBulkPrice, setVariantBulkPrice] = useState("");
  const [variantBulkCompareAt, setVariantBulkCompareAt] = useState("");
  const [variantBulkCost, setVariantBulkCost] = useState("");
  const [variantBulkStock, setVariantBulkStock] = useState("");
  const [variantBulkWeight, setVariantBulkWeight] = useState("");
  const [variantBulkWeightUnit, setVariantBulkWeightUnit] = useState("kg");
  const [variantSkuPrefix, setVariantSkuPrefix] = useState("");
  const [locationInventoryRows, setLocationInventoryRows] = useState<Array<{
    id: string;
    product_id: string;
    variant_id?: string | null;
    store_id?: string | null;
    warehouse_id?: string | null;
    stock: number;
    location_label?: string;
    variants?: { id: string; title?: string | null; sku?: string | null } | null;
  }>>([]);
  const [locationTargets, setLocationTargets] = useState<Array<{
    key: string;
    label: string;
    warehouse_id: string | null;
    store_id: string | null;
  }>>([]);
  const [inventoryDrafts, setInventoryDrafts] = useState<Record<string, { targetStock: string; note: string; idemKey: string }>>({});
  const [newAdjustLocationKey, setNewAdjustLocationKey] = useState("");
  const [newAdjustVariantId, setNewAdjustVariantId] = useState("__default__");
  const [newAdjustTargetStock, setNewAdjustTargetStock] = useState("");
  const [newAdjustNote, setNewAdjustNote] = useState("");
  const [newAdjustIdemKey, setNewAdjustIdemKey] = useState("");
  const [createLocationKey, setCreateLocationKey] = useState("");
  const [createSingleStock, setCreateSingleStock] = useState("");
  const [supplierQuotes, setSupplierQuotes] = useState<Array<{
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
  }>>([]);
  const [activeSupplierList, setActiveSupplierList] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [quoteDraft, setQuoteDraft] = useState({
    supplier_id: "",
    variant_id: "__default__",
    supplier_sku: "",
    purchase_unit: "box",
    pack_size: "12",
    moq: "1",
    unit_price: "",
    currency: "MZN",
    is_preferred: false,
  });
  const [quoteAdding, setQuoteAdding] = useState(false);

  // Quick Pricing & Duplication state
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [quickPriceTarget, setQuickPriceTarget] = useState<{
    productId: string;
    variantId: string | null;
    label: string;
  } | null>(null);
  const [quickPriceVal, setQuickPriceVal] = useState("");
  const [quickCompareVal, setQuickCompareVal] = useState("");
  const [quickCostVal, setQuickCostVal] = useState("");
  const [quickPriceSaving, setQuickPriceSaving] = useState(false);

  const duplicateProduct = async (target: Product) => {
    setDuplicatingId(target.id);
    try {
      const res = await apiFetch(`/api/admin/products/${encodeURIComponent(target.id)}/duplicate`, {
        method: "POST",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(extractApiErrorMessage(json, t("products.duplicate_failed")));
      }
      toast.success(translate(locale, "products.duplicated_ok", { title: json.data?.title || target.title }));
      await fetchProducts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.duplicate_failed"));
    } finally {
      setDuplicatingId(null);
    }
  };

  const openQuickPricing = (row: Product) => {
    const productId = row.product_id || row.id;
    const variantId = row.variant_id || null;
    const label = [row.product_title || row.title, row.variant_title, row.sku].filter(Boolean).join(" · ");
    setQuickPriceTarget({ productId, variantId, label });
    setQuickPriceVal(row.price !== undefined && row.price !== null ? String(row.price) : "");
    setQuickCompareVal(row.compare_at_price !== undefined && row.compare_at_price !== null ? String(row.compare_at_price) : "");
    const existingCost = variantId
      ? (row.cost !== undefined && row.cost !== null ? String(row.cost) : "")
      : (row.cost_price || (row.cost !== undefined && row.cost !== null ? String(row.cost) : ""));
    setQuickCostVal(existingCost);
  };

  const saveQuickPricing = async () => {
    if (!quickPriceTarget) return;
    setQuickPriceSaving(true);
    try {
      const res = await apiFetch(`/api/admin/products/${encodeURIComponent(quickPriceTarget.productId)}/pricing`, {
        method: "PATCH",
        body: JSON.stringify({
          variant_id: quickPriceTarget.variantId,
          price: quickPriceVal,
          compare_at_price: quickCompareVal.trim() === "" ? null : quickCompareVal,
          cost: quickCostVal.trim() === "" ? null : quickCostVal,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(extractApiErrorMessage(json, t("common.unexpected_error")));
      }
      toast.success(t("products.quick_pricing_saved"));
      setQuickPriceTarget(null);
      await fetchProducts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.unexpected_error"));
    } finally {
      setQuickPriceSaving(false);
    }
  };

  const syncCostFromPreferredQuotes = () => {
    const activeQuotes = supplierQuotes.filter((q) => q.is_effective !== false);
    if (activeQuotes.length === 0) {
      toast.warning(t("products.sync_cost_none"));
      return;
    }
    const pickBest = (list: typeof activeQuotes) =>
      list.find((q) => q.is_preferred)
      || [...list].sort((a, b) => a.base_unit_price - b.base_unit_price)[0]
      || null;

    let synced = 0;
    const productLevelQuotes = activeQuotes.filter((q) => !q.variant_id);
    const bestProductQuote = pickBest(productLevelQuotes) || pickBest(activeQuotes);

    if (hasVariants && variants.length > 0) {
      setVariants((prev) =>
        prev.map((v) => {
          const matched = v.id
            ? pickBest(activeQuotes.filter((q) => q.variant_id === v.id)) || pickBest(productLevelQuotes)
            : bestProductQuote;
          if (!matched) return v;
          synced += 1;
          return { ...v, cost: matched.base_unit_price.toFixed(2) };
        }),
      );
    }
    if (bestProductQuote) {
      setForm((prev) => ({ ...prev, cost_price: bestProductQuote.base_unit_price.toFixed(2) }));
      synced += 1;
    }
    if (synced > 0) {
      toast.success(translate(locale, "products.sync_cost_done", { count: synced }));
    } else {
      toast.warning(t("products.sync_cost_none"));
    }
  };

  const printSelectedLabels = () => {
    const selectedRows = products.filter((p) => isRowSelected(p.id));
    if (selectedRows.length === 0) return;
    openPrintableBarcodeLabels(
      selectedRows.map((r) => ({
        title: r.product_title || r.title,
        variantTitle: r.variant_title || null,
        sku: r.sku || null,
        barcode: r.barcode || r.product_barcode || null,
        price: `$${formatMoney(r.price)}`,
      })),
      t("products.print_labels_title"),
    );
  };

  const updateVariantAt = (index: number, patch: Partial<ProductVariant>) => {
    setVariants((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const markDefaultVariant = (index: number) => {
    setVariants((prev) => prev.map((item, i) => ({ ...item, is_default: i === index })));
  };

  const updateProductImageAt = (index: number, patch: Partial<ProductImageItem>) => {
    setProductImages((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const applyVariantBulkValue = (field: keyof ProductVariant, value: string) => {
    setVariants((prev) => prev.map((variant) => ({ ...variant, [field]: value })));
  };

  const generateVariantSkus = () => {
    const prefix = variantSkuPrefix.trim();
    if (!prefix) {
      toast.error("Enter a SKU prefix");
      return;
    }
    setVariants((prev) => prev.map((variant, index) => ({
      ...variant,
      sku: `${prefix}-${String(index + 1).padStart(3, "0")}`,
    })));
  };

  const resetVariantBulkTools = () => {
    setVariantBulkPrice("");
    setVariantBulkCompareAt("");
    setVariantBulkCost("");
    setVariantBulkStock("");
    setVariantBulkWeight("");
    setVariantBulkWeightUnit("kg");
    setVariantSkuPrefix("");
  };

  // ── Image upload ──
  const handleImageUpload = async (file: File) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      alert("文件不能超过 5MB");
      return;
    }
    setUploadingImage(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("folder", "products");
      const { getStoredToken } = await import("@/contexts/auth-context");
      const token = getStoredToken() || "";
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = "Bearer " + token;
      const res = await fetch("/api/admin/media/upload", {
        method: "POST",
        credentials: "include",
        headers,
        body: formData,
      });
      const json = await res.json();
      if (!res.ok || json.error) throw new Error(json.error || "上传失败");
      // 返回的 url 用作 image_key，详情页通过它渲染商品图
      setForm((prev) => ({ ...prev, image_key: json.url || json.path || "" }));
    } catch (err) {
      alert(err instanceof Error ? err.message : "上传失败");
    } finally {
      setUploadingImage(false);
    }
  };

  const fetchProducts = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search) params.set("search", search);
      if (productView !== "all") {
        params.set("view", mapCatalogViewForQuery(granularity, productView));
      }
      if (typeFilter !== "all") params.set("type", typeFilter);
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (categoryFilter !== "all") params.set("category_id", categoryFilter);
      if (supplierFilter !== "all") params.set("supplier_id", supplierFilter);
      params.set("granularity", granularity);
      params.set("page", String(page));
      params.set("pageSize", String(pageSize));
      const res = await apiFetch(`/api/admin/products?${params}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || "Failed to load products");
      }
      setProducts(json.data || []);
      setTotal(json.total || json.data?.length || 0);
      setViewCounts({ ...DEFAULT_VIEW_COUNTS, ...(json.viewCounts || {}) });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load products");
    } finally { setLoading(false); }
  }, [search, productView, typeFilter, statusFilter, categoryFilter, supplierFilter, page, granularity]);

  const fetchCategories = useCallback(async () => {
    try {
      const res = await apiFetch("/api/admin/categories");
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || "Failed to load categories");
      }
      setCategories(json.data || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load categories");
    }
  }, []);

  const fetchProductTypes = useCallback(async () => {
    try {
      const res = await apiFetch("/api/admin/product-types?active=true");
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) throw new Error(json.error || "Failed to load product types");
      setProductTypes(json.data || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load product types");
      setProductTypes([
        { id: "builtin-service", code: "service", label: "咨询服务", label_en: "Service", description: "", sort_order: 1, is_active: true, is_builtin: true },
        { id: "builtin-virtual", code: "virtual", label: "虚拟商品", label_en: "Digital Product", description: "", sort_order: 2, is_active: true, is_builtin: true },
        { id: "builtin-physical", code: "physical", label: "实体商品", label_en: "Physical Product", description: "", sort_order: 3, is_active: true, is_builtin: true },
      ]);
    }
  }, []);

  const fetchSavedViews = useCallback(async () => {
    try {
      const res = await apiFetch("/api/admin/products/views?scope=products");
      const json = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(json.data)) {
        setSavedViews(json.data);
      }
    } catch (err) {
      console.warn("[admin/products] failed to load saved views:", err);
    }
  }, []);

  useEffect(() => { fetchProducts(); }, [fetchProducts]);
  useEffect(() => { fetchCategories(); }, [fetchCategories]);
  useEffect(() => { fetchProductTypes(); }, [fetchProductTypes]);
  useEffect(() => { fetchSavedViews(); }, [fetchSavedViews]);
  useEffect(() => {
    apiFetch("/api/admin/suppliers?status=active")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (json && Array.isArray(json.data)) {
          setActiveSupplierList(json.data);
        }
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    setSelectedIds(new Set());
    setSelectedProductByRow(new Map());
    setSelectAllMatching(false);
    setExcludedMatchingIds(new Set());
  }, [search, productView, typeFilter, statusFilter, categoryFilter, supplierFilter, granularity]);

  const productTypeOptions = productTypes.length > 0 ? productTypes : [
    { id: "fallback-service", code: "service", label: "咨询服务" },
    { id: "fallback-virtual", code: "virtual", label: "虚拟商品" },
    { id: "fallback-physical", code: "physical", label: "实体商品" },
  ];
  const productTypeLabel = (code: string) =>
    productTypeOptions.find((type) => type.code === code)?.label || code;
  const switchProductView = (view: ProductViewKey) => {
    setProductView(view);
    setStatusFilter("all");
    setPage(1);
  };
  const switchGranularity = (next: CatalogGranularity) => {
    setGranularity(next);
    setPage(1);
  };
  const createCurrentSavedView = async () => {
    const cleanName = saveViewName.trim();
    if (!cleanName) return;
    setSavingView(true);
    try {
      const res = await apiFetch("/api/admin/products/views", {
        method: "POST",
        body: JSON.stringify({
          scope: "products",
          name: cleanName,
          filters: {
            search: search.trim() || undefined,
            type: typeFilter !== "all" ? typeFilter : undefined,
            status: statusFilter !== "all" ? statusFilter : undefined,
            view: productView !== "all" ? productView : undefined,
            category_id: categoryFilter !== "all" ? categoryFilter : undefined,
            supplier_id: supplierFilter !== "all" ? supplierFilter : undefined,
            granularity,
          },
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) throw new Error(json.error || t("products.saved_views_save_failed"));
      toast.success(t("products.saved_views_saved"));
      setSaveViewName("");
      setSaveViewOpen(false);
      await fetchSavedViews();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.saved_views_save_failed"));
    } finally {
      setSavingView(false);
    }
  };
  const applySavedView = (item: SavedViewItem) => {
    const nextGranularity = item.filters.granularity === "sku" ? "sku" : "product";
    const nextView = item.filters.view && Object.prototype.hasOwnProperty.call(DEFAULT_VIEW_COUNTS, item.filters.view)
      ? (item.filters.view as ProductViewKey)
      : "all";
    setGranularity(nextGranularity);
    setProductView(nextView);
    setTypeFilter(item.filters.type || "all");
    setStatusFilter(item.filters.status || "all");
    setCategoryFilter(item.filters.category_id || "all");
    setSupplierFilter(item.filters.supplier_id || "all");
    setSearch(item.filters.search || "");
    setPage(1);
  };
  const removeSavedView = async (id: string) => {
    try {
      const res = await apiFetch(`/api/admin/products/views?id=${encodeURIComponent(id)}&scope=products`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(t("products.saved_views_delete_failed"));
      await fetchSavedViews();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.saved_views_delete_failed"));
    }
  };

  const visibleProductIds = products.map((product) => product.id);
  const isRowSelected = (id: string) =>
    selectAllMatching ? !excludedMatchingIds.has(id) : selectedIds.has(id);
  const allVisibleSelected = visibleProductIds.length > 0
    && visibleProductIds.every((id) => isRowSelected(id));
  const selectedCount = selectAllMatching
    ? Math.max(0, total - excludedMatchingIds.size)
    : selectedIds.size;

  const toggleProductSelection = (id: string) => {
    const row = products.find((p) => p.id === id);
    const parentProductId = row?.product_id || row?.id || id;
    if (selectAllMatching) {
      setExcludedMatchingIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const nextMap = new Map(selectedProductByRow);
      if (next.has(id)) {
        next.delete(id);
        nextMap.delete(id);
      } else {
        next.add(id);
        nextMap.set(id, parentProductId);
      }
      setSelectedProductByRow(nextMap);
      return next;
    });
  };
  const toggleVisibleSelection = () => {
    if (selectAllMatching) {
      setExcludedMatchingIds((prev) => {
        const next = new Set(prev);
        if (allVisibleSelected) {
          visibleProductIds.forEach((id) => next.add(id));
        } else {
          visibleProductIds.forEach((id) => next.delete(id));
        }
        return next;
      });
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const nextMap = new Map(selectedProductByRow);
      if (allVisibleSelected) {
        visibleProductIds.forEach((id) => {
          next.delete(id);
          nextMap.delete(id);
        });
      } else {
        products.forEach((row) => {
          next.add(row.id);
          nextMap.set(row.id, row.product_id || row.id);
        });
      }
      setSelectedProductByRow(nextMap);
      return next;
    });
  };
  const clearSelection = () => {
    setSelectedIds(new Set());
    setSelectedProductByRow(new Map());
    setSelectAllMatching(false);
    setExcludedMatchingIds(new Set());
  };
  const buildSelectionPayload = (forSkuAction: boolean) => {
    const mappedView = mapCatalogViewForQuery(granularity, productView);
    if (selectAllMatching) {
      return {
        selection_mode: "matching" as const,
        granularity,
        excluded_ids: Array.from(excludedMatchingIds),
        filters: {
          search: search.trim() || undefined,
          type: typeFilter !== "all" ? typeFilter : undefined,
          status: statusFilter !== "all" ? statusFilter : undefined,
          view: mappedView !== "all" ? mappedView : undefined,
          category_id: categoryFilter !== "all" ? categoryFilter : undefined,
          supplier_id: supplierFilter !== "all" ? supplierFilter : undefined,
          granularity,
        },
      };
    }
    if (!forSkuAction && granularity === "sku") {
      const uniqueProductIds = Array.from(
        new Set(Array.from(selectedIds).map((id) => selectedProductByRow.get(id) || id)),
      );
      return {
        selection_mode: "explicit" as const,
        granularity: "product" as const,
        ids: uniqueProductIds,
      };
    }
    return {
      selection_mode: "explicit" as const,
      granularity,
      ids: Array.from(selectedIds),
    };
  };
  const resetBulkCatalogForm = () => {
    setBulkCategoryId(KEEP_CATEGORY_VALUE);
    setBulkVendorEnabled(false);
    setBulkVendor("");
    setBulkCollectionEnabled(false);
    setBulkCollection("");
    setBulkTagMode("add");
    setBulkTags("");
  };
  const resetBulkSkuForm = () => {
    setBulkSkuPriceMode("none");
    setBulkSkuPriceValue("");
    setBulkSkuCostMode("none");
    setBulkSkuCostValue("");
    setBulkSkuCategoryId(KEEP_CATEGORY_VALUE);
    setBulkSkuTagMode("none");
    setBulkSkuTags("");
    setBulkSkuPreview(null);
  };
  const productColumns = buildProductColumns(productTypeLabel, {
    visibleIds: visibleProductIds,
    allVisibleSelected,
    isSelected: isRowSelected,
    onToggleOne: toggleProductSelection,
    onToggleVisible: toggleVisibleSelection,
  }, t, locale, granularity);

  // ── 一键上下架 ──
  const toggleStatus = async (p: Product) => {
    const isCurrentlyActive = p.status === "active";
    const targetStatus = isCurrentlyActive ? "draft" : "published";
    try {
      const res = await apiFetch(`/api/admin/products/${p.id}/lifecycle`, {
        method: "POST",
        body: JSON.stringify({ target_status: targetStatus }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) throw new Error(extractApiErrorMessage(json, "操作失败"));
      toast.success(targetStatus === "published" ? `「${p.title}」已上架` : `「${p.title}」已下架`);
      fetchProducts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败");
    }
  };

  // ── Delete ──
  const openDelete = (p: Product) => { setDeleteTarget(p); setDeleteOpen(true); };
  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await apiFetch(`/api/admin/products/${deleteTarget.id}`, { method: "DELETE" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(extractApiErrorMessage(json, "Failed to delete product"));
      }
      toast.success("Product deleted");
      setDeleteOpen(false);
      setDeleteTarget(null);
      fetchProducts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete product");
    } finally {
      setDeleting(false);
    }
  };

  const bulkSetStatus = async (status: "active" | "inactive" | "sold") => {
    if (selectedCount === 0) return;
    setBulkBusy(true);
    try {
      const res = await apiFetch("/api/admin/products", {
        method: "PATCH",
        body: JSON.stringify({ action: "set_status", status, ...buildSelectionPayload(false) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(extractApiErrorMessage(json, "Bulk update failed"));
      }
      toast.success(`Updated ${json.data?.updated ?? selectedCount} products`);
      clearSelection();
      fetchProducts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Bulk update failed");
    } finally {
      setBulkBusy(false);
    }
  };

  const saveBulkCatalog = async () => {
    if (selectedCount === 0) return;

    const fields: Record<string, string | null> = {};
    if (bulkCategoryId !== KEEP_CATEGORY_VALUE) fields.category_id = bulkCategoryId;
    if (bulkVendorEnabled) fields.vendor = bulkVendor;
    if (bulkCollectionEnabled) fields.collection = bulkCollection;
    const tagValues = bulkTags.split(/[,，\n]/).map((tag) => tag.trim()).filter(Boolean);
    const tags = tagValues.length > 0 ? { mode: bulkTagMode, values: tagValues } : undefined;

    if (Object.keys(fields).length === 0 && !tags) {
      toast.error("Choose at least one field to update");
      return;
    }

    setBulkBusy(true);
    try {
      const res = await apiFetch("/api/admin/products", {
        method: "PATCH",
        body: JSON.stringify({ action: "update_catalog", fields, tags, ...buildSelectionPayload(false) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(extractApiErrorMessage(json, "Bulk edit failed"));
      }
      toast.success(`Updated ${json.data?.updated ?? selectedCount} products`);
      setBulkCatalogOpen(false);
      resetBulkCatalogForm();
      clearSelection();
      fetchProducts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Bulk edit failed");
    } finally {
      setBulkBusy(false);
    }
  };

  const confirmBulkDelete = async () => {
    if (selectedCount === 0) return;
    setBulkBusy(true);
    try {
      const res = await apiFetch("/api/admin/products", {
        method: "PATCH",
        body: JSON.stringify({ action: "delete", ...buildSelectionPayload(false) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(extractApiErrorMessage(json, "Bulk delete failed"));
      }
      toast.success(`Deleted ${json.data?.deleted ?? selectedCount} products`);
      setBulkDeleteOpen(false);
      clearSelection();
      fetchProducts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Bulk delete failed");
    } finally {
      setBulkBusy(false);
    }
  };

  const buildBulkSkuRules = () => {
    const rules: Record<string, unknown> = {};
    if (bulkSkuPriceMode !== "none") {
      rules.price_rule = { mode: bulkSkuPriceMode, value: Number(bulkSkuPriceValue || 0) };
    }
    if (bulkSkuCostMode !== "none") {
      rules.cost_rule = { mode: bulkSkuCostMode, value: Number(bulkSkuCostValue || 0) };
    }
    if (bulkSkuCategoryId !== KEEP_CATEGORY_VALUE) {
      rules.category_id = bulkSkuCategoryId;
    }
    if (bulkSkuTagMode !== "none") {
      const values = bulkSkuTags.split(/[,，\n]/).map((tag) => tag.trim()).filter(Boolean);
      rules.tags = { mode: bulkSkuTagMode, values };
    }
    return rules;
  };

  const runBulkSkuEdit = async (apply: boolean) => {
    if (selectedCount === 0) return;
    setBulkSkuBusy(true);
    try {
      const rules = buildBulkSkuRules();
      const res = await apiFetch("/api/admin/products", {
        method: "PATCH",
        body: JSON.stringify({
          action: apply ? "bulk_sku_edit" : "preview_sku_edit",
          rules,
          ...buildSelectionPayload(true),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(extractApiErrorMessage(json, t("products.bulk_sku_edit_failed")));
      }
      if (!apply) {
        setBulkSkuPreview(json.data as BulkSkuPreviewResponse);
      } else {
        toast.success(
          translate(locale, "products.bulk_preview_summary", {
            changed: json.data?.updated_skus ?? 0,
            total: json.data?.updated_skus ?? 0,
            products: json.data?.updated_products ?? 0,
          }),
        );
        setBulkSkuOpen(false);
        resetBulkSkuForm();
        clearSelection();
        fetchProducts();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.bulk_sku_edit_failed"));
    } finally {
      setBulkSkuBusy(false);
    }
  };

  // ── Edit / Create ──
  const loadBasicProduct = async (productId: string) => {
    setBasicLoadState("loading");
    setBasicLoadError(null);
    try {
      const res = await apiFetch(`/api/admin/products/${productId}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error || !json.data) {
        throw new Error(extractApiErrorMessage(json, t("products.load_failed_generic")));
      }
      const nextForm = productToFormData(json.data as Record<string, unknown>);
      setEditTarget(json.data as Product);
      setForm(nextForm);
      setInitialForm(nextForm);
      setBasicLoadState("loaded");
    } catch (err) {
      setBasicLoadState("error");
      setBasicLoadError(err instanceof Error ? err.message : t("products.load_failed_generic"));
    }
  };

  const loadProductVariants = async (productId: string) => {
    setVariantsLoadState("loading");
    setVariantsLoadError(null);
    try {
      const res = await apiFetch(`/api/admin/products/${productId}/variants`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(extractApiErrorMessage(json, t("products.load_failed_generic")));
      }
      const existing = (json.data || []) as Array<Record<string, unknown>>;
      const mapped = mapApiVariantsToForm(existing);
      const hasAny = mapped.length > 0;
      setVariants(mapped);
      setInitialVariants(mapped);
      setHasVariants(hasAny);
      setInitialHasVariants(hasAny);
      setVariantsLoadState("loaded");
    } catch (err) {
      setVariantsLoadState("error");
      setVariantsLoadError(err instanceof Error ? err.message : t("products.load_failed_generic"));
    }
  };

  const loadProductImages = async (productId: string) => {
    setImagesLoadState("loading");
    setImagesLoadError(null);
    try {
      const res = await apiFetch(`/api/admin/products/${productId}/images`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(extractApiErrorMessage(json, t("products.load_failed_generic")));
      }
      const images = (json.data || []) as Array<Record<string, unknown>>;
      const mapped = mapApiImagesToForm(images);
      setProductImages(mapped);
      setInitialImages(mapped);
      setImagesLoadState("loaded");
    } catch (err) {
      setImagesLoadState("error");
      setImagesLoadError(err instanceof Error ? err.message : t("products.load_failed_generic"));
    }
  };

  const fetchActiveLocationTargets = async () => {
    const [whRes, storeRes] = await Promise.all([
      apiFetch("/api/admin/warehouses?type=warehouse"),
      apiFetch("/api/admin/stores"),
    ]);
    const whJson = await whRes.json().catch(() => ({ data: [] }));
    const storeJson = await storeRes.json().catch(() => ({ data: [] }));
    const targets: typeof locationTargets = [];
    for (const w of (whJson.data || []) as Array<{ id: string; name: string; is_active?: boolean; type?: string }>) {
      if (w.is_active === false || w.type === "supplier") continue;
      targets.push({ key: `wh:${w.id}`, label: w.name, warehouse_id: w.id, store_id: null });
    }
    for (const s of (storeJson.data || []) as Array<{ id: string; name: string; status?: string }>) {
      if (s.status && s.status !== "active") continue;
      targets.push({ key: `store:${s.id}`, label: s.name, warehouse_id: null, store_id: s.id });
    }
    setLocationTargets(targets);
    return targets;
  };

  const loadProductLocationInventory = async (productId: string) => {
    try {
      const [invRes, targets, quoteRes, supRes] = await Promise.all([
        apiFetch(`/api/admin/inventory?product_id=${encodeURIComponent(productId)}`),
        fetchActiveLocationTargets(),
        apiFetch(`/api/admin/products/${encodeURIComponent(productId)}/suppliers`),
        apiFetch("/api/admin/suppliers?active=true"),
      ]);
      const invJson = await invRes.json().catch(() => ({ data: [] }));
      const quoteJson = await quoteRes.json().catch(() => ({ data: { quotes: [] } }));
      const supJson = await supRes.json().catch(() => ({ data: [] }));
      setSupplierQuotes(quoteJson.data?.quotes || []);
      setActiveSupplierList((supJson.data || []) as Array<{ id: string; code: string; name: string }>);

      const rows = (invJson.data || []) as typeof locationInventoryRows;
      setLocationInventoryRows(rows);
      const drafts: Record<string, { targetStock: string; note: string; idemKey: string }> = {};
      for (const row of rows) {
        drafts[row.id] = { targetStock: String(row.stock ?? 0), note: "", idemKey: createClientIdempotencyKey() };
      }
      setInventoryDrafts(drafts);

      setNewAdjustLocationKey(targets[0]?.key || "");
      setNewAdjustVariantId("__default__");
      setNewAdjustTargetStock("");
      setNewAdjustNote("");
      setNewAdjustIdemKey(createClientIdempotencyKey());
    } catch (err) {
      console.warn("[admin/products] failed to load location inventory metadata:", err);
    }
  };

  const addProductSupplierQuote = async () => {
    if (!editTarget || !quoteDraft.supplier_id || !quoteDraft.unit_price) {
      toast.error(t("products.supplier_select"));
      return;
    }
    setQuoteAdding(true);
    try {
      const res = await apiFetch(`/api/admin/products/${encodeURIComponent(editTarget.id)}/suppliers`, {
        method: "POST",
        body: JSON.stringify({
          supplier_id: quoteDraft.supplier_id,
          variant_id: quoteDraft.variant_id === "__default__" ? null : quoteDraft.variant_id,
          supplier_sku: quoteDraft.supplier_sku || null,
          purchase_unit: quoteDraft.purchase_unit || "unit",
          pack_size: Number(quoteDraft.pack_size || 1),
          moq: Number(quoteDraft.moq || 1),
          unit_price: Number(quoteDraft.unit_price),
          currency: quoteDraft.currency || "MZN",
          is_preferred: quoteDraft.is_preferred,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) throw new Error(extractApiErrorMessage(json, t("products.quote_save_failed")));
      toast.success(t("suppliers.saved"));
      setQuoteDraft((prev) => ({ ...prev, supplier_sku: "", unit_price: "", is_preferred: false }));
      await loadProductLocationInventory(editTarget.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.quote_save_failed"));
    } finally {
      setQuoteAdding(false);
    }
  };

  const setPreferredProductQuote = async (quoteId: string) => {
    if (!editTarget) return;
    try {
      const res = await apiFetch(`/api/admin/products/${encodeURIComponent(editTarget.id)}/suppliers`, {
        method: "PATCH",
        body: JSON.stringify({ quote_id: quoteId, is_preferred: true }),
      });
      if (!res.ok) throw new Error(t("products.quote_action_failed"));
      await loadProductLocationInventory(editTarget.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.quote_action_failed"));
    }
  };

  const openEdit = async (p?: Product) => {
    resetVariantBulkTools();
    setConflictState(null);
    setLocationInventoryRows([]);
    setInventoryDrafts({});
    setCreateSingleStock("");
    if (p) {
      const rowForm = productToFormData(p as unknown as Record<string, unknown>);
      setEditTarget(p);
      setForm(rowForm);
      setInitialForm(rowForm);
      setVariants([]);
      setInitialVariants([]);
      setHasVariants(false);
      setInitialHasVariants(false);
      setProductImages([]);
      setInitialImages([]);
      setEditOpen(true);
      await Promise.all([
        loadBasicProduct(p.id),
        loadProductVariants(p.id),
        loadProductImages(p.id),
        loadProductLocationInventory(p.id),
      ]);
    } else {
      setEditTarget(null);
      setForm(DEFAULT_FORM);
      setInitialForm(DEFAULT_FORM);
      setVariants([]);
      setInitialVariants([]);
      setHasVariants(false);
      setInitialHasVariants(false);
      setProductImages([]);
      setInitialImages([]);
      setBasicLoadState("loaded");
      setBasicLoadError(null);
      setVariantsLoadState("loaded");
      setVariantsLoadError(null);
      setImagesLoadState("loaded");
      setImagesLoadError(null);
      setEditOpen(true);
      fetchActiveLocationTargets()
        .then((targets) => {
          setCreateLocationKey((prev) => prev || targets[0]?.key || "");
        })
        .catch(() => {});
    }
  };

  useEffect(() => {
    openEditRef.current = openEdit;
  });

  useEffect(() => {
    if (!pendingEditId) return;
    openEditRef.current?.({ id: pendingEditId } as Product);
  }, [pendingEditId]);

  const closeEditDialog = () => {
    setEditOpen(false);
    setSaving(false);
    setConflictState(null);
    setArchiveRedirectTo("");
    setPendingEditId(null);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("edit")) {
        url.searchParams.delete("edit");
        window.history.replaceState(null, "", url.toString());
      }
    }
  };

  const applyArchiveRedirectIfNeeded = async (targetId: string) => {
    const redirectTarget = archiveRedirectTo.trim();
    if (form.publish_status !== "archived" || !redirectTarget || !targetId) return;
    const res = await apiFetch(`/api/admin/products/${targetId}/lifecycle`, {
      method: "POST",
      body: JSON.stringify({
        target_status: "archived",
        archive_redirect_to: redirectTarget,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.error) {
      throw new Error(extractApiErrorMessage(json, "Failed to apply archive redirect"));
    }
  };

  const applyServerConflictValues = (details: ProductConflictDetails) => {
    if (details.latestProduct) {
      const latestForm = productToFormData(details.latestProduct);
      setInitialForm(latestForm);
      setForm((prev) => {
        const next = { ...prev };
        for (const conflict of details.conflicts) {
          if (conflict.scope === "product" && conflict.field in latestForm) {
            const key = conflict.field as keyof ProductFormData;
            next[key] = latestForm[key];
          }
        }
        return next;
      });
    }
    if (details.latestVariants) {
      const latestVars = mapApiVariantsToForm(details.latestVariants);
      setInitialVariants(latestVars);
      setInitialHasVariants(latestVars.length > 0);
      setVariants(latestVars);
      setHasVariants(latestVars.length > 0);
    }
    setConflictState(null);
  };

  const confirmOverwriteConflicts = async (details: ProductConflictDetails) => {
    const nextInitialForm = details.latestProduct
      ? productToFormData(details.latestProduct)
      : initialForm ?? form;
    const nextInitialVariants = details.latestVariants
      ? mapApiVariantsToForm(details.latestVariants)
      : initialVariants;
    const nextInitialHasVariants = details.latestVariants
      ? nextInitialVariants.length > 0
      : initialHasVariants;

    setInitialForm(nextInitialForm);
    setInitialVariants(nextInitialVariants);
    setInitialHasVariants(nextInitialHasVariants);
    setConflictState(null);

    await saveProduct({
      forceOverwrite: true,
      overrideInitialForm: nextInitialForm,
      overrideInitialVariants: nextInitialVariants,
      overrideInitialHasVariants: nextInitialHasVariants,
    });
  };

  const saveProduct = async (options?: {
    forceOverwrite?: boolean;
    overrideInitialForm?: ProductFormData;
    overrideInitialVariants?: ProductVariant[];
    overrideInitialHasVariants?: boolean;
  }) => {
    // 客户端校验：必填字段提示
    if (!form.title.trim()) {
      toast.error("请填写商品标题（Title）");
      return;
    }
    if (!form.category_id) {
      toast.error("请选择商品分类（Category）");
      return;
    }
    if (!form.type) {
      toast.error("请选择商品类型（Type）");
      return;
    }
    // price 在有变体时可为空（后端自动取最低价）
    if ((!hasVariants || variants.length === 0) && variantsLoadState === "loaded") {
      if (!form.price.trim()) {
        toast.error("请填写价格（Price）或添加规格变体");
        return;
      }
      const parsedPrice = Number(form.price);
      if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
        toast.error(API_MESSAGES.supplierSkuInvalidPrice);
        return;
      }
    } else if (hasVariants && variants.length > 0 && variantsLoadState === "loaded") {
      const invalidVariant = variants.find((v) => {
        const trimmed = v.price.trim();
        const num = trimmed ? Number(trimmed) : NaN;
        return !Number.isFinite(num) || num < 0;
      });
      if (invalidVariant) {
        toast.error(API_MESSAGES.supplierSkuInvalidPrice);
        return;
      }
    }

    setSaving(true);
    let savedBasicOrVariantsThisAttempt = false;
    try {
      let productId = editTarget?.id;

      if (editTarget) {
        const pendingStockAdjustments: ProductStockAdjustmentPayload[] = [];
        for (const row of locationInventoryRows) {
          if (!row.warehouse_id && !row.store_id) continue;
          const draft = inventoryDrafts[row.id];
          if (!draft || draft.targetStock.trim() === "") continue;
          const targetNum = Number(draft.targetStock);
          if (!Number.isInteger(targetNum) || targetNum < 0) {
            toast.error(t("products.stock_non_negative_integer"));
            return;
          }
          if (targetNum !== row.stock) {
            pendingStockAdjustments.push({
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
        if (newAdjustLocationKey && newAdjustTargetStock.trim() !== "") {
          const loc = locationTargets.find((item) => item.key === newAdjustLocationKey);
          const targetNum = Number(newAdjustTargetStock);
          if (!loc) {
            toast.error(t("inventory.location_required_hint"));
            return;
          }
          if (!Number.isInteger(targetNum) || targetNum < 0) {
            toast.error(t("products.stock_non_negative_integer"));
            return;
          }
          if (hasVariants && variants.length > 0 && newAdjustVariantId === "__default__") {
            toast.error(t("inventory.variant_required_hint"));
            return;
          }
          const newAdjustVariant = newAdjustVariantId === "__default__" ? null : newAdjustVariantId;
          const existingLocRow = locationInventoryRows.find(
            (row) =>
              (row.variant_id || null) === newAdjustVariant &&
              (row.warehouse_id || null) === (loc.warehouse_id || null) &&
              (row.store_id || null) === (loc.store_id || null),
          );
          pendingStockAdjustments.push({
            variant_id: newAdjustVariant,
            warehouse_id: loc.warehouse_id,
            store_id: loc.store_id,
            target_stock: targetNum,
            // No row yet means the server creates it at 0.
            expected_stock: existingLocRow ? existingLocRow.stock : 0,
            note: newAdjustNote.trim() || null,
            idempotency_key: newAdjustIdemKey || createClientIdempotencyKey(),
          });
        }

        const plan = buildProductSaveRequest({
          initialForm: options?.overrideInitialForm ?? initialForm ?? form,
          currentForm: form,
          variantsLoadState,
          initialVariants: options?.overrideInitialVariants ?? initialVariants,
          initialHasVariants: options?.overrideInitialHasVariants ?? initialHasVariants,
          currentVariants: variants,
          currentHasVariants: hasVariants,
          imagesLoadState,
          initialImages,
          currentImages: productImages,
          stockAdjustments: pendingStockAdjustments,
          forceOverwrite: options?.forceOverwrite,
        });

        const hasArchiveRedirect =
          form.publish_status === "archived" && archiveRedirectTo.trim() !== "";
        if (!plan.hasProductOrVariantSave && !plan.imagesSaveNeeded && !hasArchiveRedirect) {
          toast.info(t("products.no_changes"));
          closeEditDialog();
          return;
        }

        if (plan.hasProductOrVariantSave) {
          const res = await apiFetch(`/api/admin/products/${editTarget.id}`, {
            method: "PUT",
            body: JSON.stringify(plan.productBody),
          });
          const json = await res.json().catch(() => ({}));
          if (res.status === 409) {
            const conflict = extractProductConflict(json);
            if (conflict) {
              setConflictState(conflict);
              return;
            }
            if ((json as { error?: { code?: string } }).error?.code === "INVENTORY_CONFLICT") {
              // Stock moved since the editor loaded it: show the current figures before retrying.
              await loadProductLocationInventory(editTarget.id);
            }
          }
          if (!res.ok || json.error) {
            throw new Error(extractApiErrorMessage(json, "Failed to save product"));
          }
          savedBasicOrVariantsThisAttempt = true;
          if (json.data) {
            const syncedForm = productToFormData(json.data as Record<string, unknown>);
            setEditTarget(json.data as Product);
            setForm(syncedForm);
            setInitialForm(syncedForm);
          }
          if (Array.isArray(json.variants)) {
            const syncedVariants = mapApiVariantsToForm(json.variants as Array<Record<string, unknown>>);
            setVariants(syncedVariants);
            setInitialVariants(syncedVariants);
            setHasVariants(syncedVariants.length > 0);
            setInitialHasVariants(syncedVariants.length > 0);
          }
          if (Array.isArray(json.inventory_adjustments) && json.inventory_adjustments.length > 0) {
            await loadProductLocationInventory(editTarget.id);
          }
        }

        if (plan.imagesSaveNeeded) {
          const normalizedImages = productImages
            .filter((image) => image.src.trim())
            .map((image, index) => ({
              ...image,
              original_url: image.original_url || image.src,
              position: index + 1,
            }));
          const imageRes = await apiFetch(`/api/admin/products/${editTarget.id}/images`, {
            method: "PUT",
            body: JSON.stringify({ images: normalizedImages }),
          });
          const imageJson = await imageRes.json().catch(() => ({}));
          if (!imageRes.ok || imageJson.error) {
            throw new Error(
              savedBasicOrVariantsThisAttempt
                ? t("products.images_retry_hint")
                : extractApiErrorMessage(imageJson, "Failed to save product images"),
            );
          }
          const syncedImages = mapApiImagesToForm((imageJson.data || []) as Array<Record<string, unknown>>);
          setProductImages(syncedImages);
          setInitialImages(syncedImages);
        }
        await applyArchiveRedirectIfNeeded(editTarget.id);
      } else {
        const normalizedImages = productImages
          .filter((image) => image.src.trim())
          .map((image, index) => ({
            ...image,
            original_url: image.original_url || image.src,
            position: index + 1,
          }));

        const initialStockAdjustments: Array<ProductStockAdjustmentPayload & { variant_index?: number }> = [];
        if (form.type === "physical") {
          const selectedLoc = locationTargets.find((item) => item.key === createLocationKey) || null;
          if (hasVariants && variants.length > 0) {
            for (let idx = 0; idx < variants.length; idx++) {
              const rawStock = variants[idx].stock.trim();
              if (!rawStock || rawStock === "0") continue;
              const num = Number(rawStock);
              if (!Number.isInteger(num) || num < 0) {
                toast.error(t("products.stock_non_negative_integer"));
                return;
              }
              if (num > 0 && !selectedLoc) {
                toast.error(t("inventory.location_required_hint"));
                return;
              }
              if (selectedLoc) {
                initialStockAdjustments.push({
                  variant_index: idx,
                  warehouse_id: selectedLoc.warehouse_id,
                  store_id: selectedLoc.store_id,
                  target_stock: num,
                  idempotency_key: createClientIdempotencyKey(),
                });
              }
            }
          } else if (createSingleStock.trim() !== "") {
            const num = Number(createSingleStock.trim());
            if (!Number.isInteger(num) || num < 0) {
              toast.error(t("products.stock_non_negative_integer"));
              return;
            }
            if (num > 0 && !selectedLoc) {
              toast.error(t("inventory.location_required_hint"));
              return;
            }
            if (selectedLoc) {
              initialStockAdjustments.push({
                variant_id: null,
                warehouse_id: selectedLoc.warehouse_id,
                store_id: selectedLoc.store_id,
                target_stock: num,
                idempotency_key: createClientIdempotencyKey(),
              });
            }
          }
        }

        const body: Record<string, unknown> = {
          ...form,
          variants: hasVariants ? variants : [],
          ...(normalizedImages.length > 0 ? { images: normalizedImages } : {}),
          ...(initialStockAdjustments.length > 0 ? { initial_stock_adjustments: initialStockAdjustments } : {}),
        };
        const res = await apiFetch("/api/admin/products", {
          method: "POST",
          body: JSON.stringify(body),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || json.error || !json.data?.id) {
          throw new Error(extractApiErrorMessage(json, "Failed to save product"));
        }
        productId = String(json.data.id);
        const createdForm = productToFormData(json.data as Record<string, unknown>);
        setEditTarget(json.data as Product);
        setForm(createdForm);
        setInitialForm(createdForm);
        if (Array.isArray(json.variants)) {
          const syncedVariants = mapApiVariantsToForm(json.variants as Array<Record<string, unknown>>);
          setVariants(syncedVariants);
          setInitialVariants(syncedVariants);
          setHasVariants(syncedVariants.length > 0);
          setInitialHasVariants(syncedVariants.length > 0);
        } else {
          setInitialVariants(variants);
          setInitialHasVariants(hasVariants && variants.length > 0);
        }
        setVariantsLoadState("loaded");
        setImagesLoadState("loaded");
        savedBasicOrVariantsThisAttempt = true;

        if (Array.isArray(json.images)) {
          const syncedImages = mapApiImagesToForm(json.images as Array<Record<string, unknown>>);
          setProductImages(syncedImages);
          setInitialImages(syncedImages);
        } else if (normalizedImages.length > 0) {
          const imageRes = await apiFetch(`/api/admin/products/${productId}/images`, {
            method: "PUT",
            body: JSON.stringify({ images: normalizedImages }),
          });
          const imageJson = await imageRes.json().catch(() => ({}));
          if (!imageRes.ok || imageJson.error) {
            throw new Error(t("products.images_retry_hint"));
          }
          const syncedImages = mapApiImagesToForm((imageJson.data || []) as Array<Record<string, unknown>>);
          setProductImages(syncedImages);
          setInitialImages(syncedImages);
        } else {
          setInitialImages([]);
        }
        await applyArchiveRedirectIfNeeded(productId);
      }

      toast.success(editTarget ? "Product updated" : "Product created");
      closeEditDialog();
      fetchProducts();
    } catch (err) {
      console.error("[saveProduct] 保存失败:", err);
      toast.error(err instanceof Error ? err.message : "Failed to save product");
      if (savedBasicOrVariantsThisAttempt) {
        fetchProducts();
      }
    } finally { setSaving(false); }
  };

  return (
    <>
      <Suspense fallback={null}>
        <ProductsUrlSync onSync={applyUrlParams} />
      </Suspense>
      <PageHeader
        title={t("admin.products")}
        description={t("admin.manage_products") || "Manage your product catalog"}
        actions={
          <div className="flex items-center gap-2">
            {categories.length === 0 && (
              <span className="text-xs text-red-500">请先创建分类</span>
            )}
            <Button size="sm" onClick={() => openEdit()} disabled={categories.length === 0}>
              <Plus className="h-4 w-4 mr-1.5" /> New Product
            </Button>
          </div>
        }
      />

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {PRODUCT_VIEWS.map((view) => {
            const mappedCurrentView = mapCatalogViewForQuery(granularity, productView);
            const mappedTabView = mapCatalogViewForQuery(granularity, view.key);
            const active =
              productView === view.key ||
              (view.key === "whole_out_of_stock" && granularity === "product" && productView === "out_of_stock") ||
              (view.key === "variant_out_of_stock" && granularity === "sku" && productView === "out_of_stock");
            const countKey = (mappedTabView in viewCounts ? mappedTabView : view.key) as ProductViewKey;
            const count = viewCounts[countKey] ?? 0;
            void mappedCurrentView;
            return (
              <Button
                key={view.key}
                type="button"
                variant={active ? "default" : "outline"}
                size="sm"
                onClick={() => switchProductView(view.key)}
                className={active ? "" : view.tone}
              >
                {view.labelKey ? t(view.labelKey) : view.label}
                <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[11px] ${active ? "bg-white/20 text-current" : "bg-gray-100 text-gray-600"}`}>
                  {count}
                </span>
              </Button>
            );
          })}
        </div>
        <div className="inline-flex rounded-md border bg-muted/40 p-0.5">
          <Button
            type="button"
            variant={granularity === "product" ? "default" : "ghost"}
            size="sm"
            className="h-7 px-2.5 text-xs"
            onClick={() => switchGranularity("product")}
          >
            {t("products.mode_product")}
          </Button>
          <Button
            type="button"
            variant={granularity === "sku" ? "default" : "ghost"}
            size="sm"
            className="h-7 px-2.5 text-xs"
            onClick={() => switchGranularity("sku")}
          >
            {t("products.mode_sku")}
          </Button>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="inline-flex items-center gap-1 font-medium text-muted-foreground">
          <BookmarkSimple className="h-3.5 w-3.5" />
          {t("products.saved_views_title")}:
        </span>
        {savedViews.map((sv) => (
          <span
            key={sv.id}
            className="inline-flex items-center gap-1 rounded-full border bg-background px-2.5 py-0.5 hover:bg-muted/60"
          >
            <button type="button" className="font-medium" onClick={() => applySavedView(sv)}>
              {sv.name}
            </button>
            <button
              type="button"
              aria-label={translate(locale, "products.saved_view_remove_aria", { name: sv.name })}
              className="text-muted-foreground hover:text-destructive"
              onClick={() => removeSavedView(sv.id)}
            >
              ×
            </button>
          </span>
        ))}
        {saveViewOpen ? (
          <div className="inline-flex items-center gap-1.5">
            <Input
              className="h-7 w-40 text-xs"
              placeholder={t("products.saved_views_name")}
              value={saveViewName}
              onChange={(e) => setSaveViewName(e.target.value)}
            />
            <Button size="sm" className="h-7 px-2 text-xs" disabled={savingView || !saveViewName.trim()} onClick={createCurrentSavedView}>
              <Plus className="h-3 w-3 mr-1" />
              {t("products.saved_views_save")}
            </Button>
            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setSaveViewOpen(false)}>
              <X className="h-3 w-3" />
            </Button>
          </div>
        ) : (
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setSaveViewOpen(true)}>
            <Plus className="h-3 w-3 mr-1" />
            {t("products.saved_views_save")}
          </Button>
        )}
      </div>

      <FilterBar
        searchValue={search}
        onSearchChange={(v) => { setSearch(v); setPage(1); }}
        searchPlaceholder={t("products.picker_placeholder")}
        filters={[
          {
            key: "type", label: "Type", value: typeFilter,
            options: [
              { label: "All Types", value: "all" },
              ...productTypeOptions.map((type) => ({ label: type.label, value: type.code })),
            ],
            onChange: (v) => { setTypeFilter(v); setPage(1); },
          },
          {
            key: "status", label: "Status", value: statusFilter,
            options: [
              { label: "All Statuses", value: "all" },
              { label: "Active", value: "active" },
              { label: "Inactive", value: "inactive" },
              { label: "Sold", value: "sold" },
            ],
            onChange: (v) => { setStatusFilter(v); setPage(1); },
          },
          {
            key: "category_id", label: t("products.filter_category_label"), value: categoryFilter,
            options: [
              { label: t("products.filter_all_categories"), value: "all" },
              ...categories.map((cat) => ({ label: cat.name, value: cat.id })),
            ],
            onChange: (v) => { setCategoryFilter(v); setPage(1); },
          },
          {
            key: "supplier_id", label: t("products.filter_supplier_label"), value: supplierFilter,
            options: [
              { label: t("products.filter_all_suppliers"), value: "all" },
              ...activeSupplierList.map((s) => ({ label: `${s.code} · ${s.name}`, value: s.id })),
            ],
            onChange: (v) => { setSupplierFilter(v); setPage(1); },
          },
        ]}
        actions={
          <div className="flex gap-2">
            <Link href="/admin/products/import">
              <Button variant="outline" size="sm"><Upload className="h-3.5 w-3.5 mr-1" />Import</Button>
            </Link>
            <Link href="/admin/products/export">
              <Button variant="outline" size="sm"><Download className="h-3.5 w-3.5 mr-1" />Export</Button>
            </Link>
          </div>
        }
      />

      {selectedCount > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2 text-sm text-blue-900">
            <span>
              Selected <span className="font-semibold">{selectedCount}</span> products
            </span>
            {selectAllMatching ? (
              <Badge variant="secondary" className="text-xs">
                {translate(locale, "products.all_matching_selected", { total: selectedCount })}
              </Badge>
            ) : (
              total > selectedCount && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto p-0 text-xs text-blue-700 underline"
                  onClick={() => {
                    setSelectAllMatching(true);
                    setExcludedMatchingIds(new Set());
                  }}
                >
                  {translate(locale, "products.select_all_matching", { total })}
                </Button>
              )
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={bulkBusy} onClick={() => bulkSetStatus("active")}>
              <Power className="h-3.5 w-3.5 text-green-600" /> Publish
            </Button>
            <Button variant="outline" size="sm" disabled={bulkBusy} onClick={() => bulkSetStatus("inactive")}>
              <Power className="h-3.5 w-3.5 text-gray-500" /> Unpublish
            </Button>
            <Button variant="outline" size="sm" disabled={bulkBusy} onClick={() => bulkSetStatus("sold")}>
              <Tag className="h-3.5 w-3.5 text-yellow-600" /> Mark sold
            </Button>
            <Button variant="outline" size="sm" disabled={bulkBusy} onClick={() => setBulkCatalogOpen(true)}>
              <PencilSimple className="h-3.5 w-3.5" /> Bulk edit
            </Button>
            <Button variant="outline" size="sm" disabled={bulkBusy} onClick={() => { resetBulkSkuForm(); setBulkSkuOpen(true); }}>
              <PencilSimple className="h-3.5 w-3.5" /> {t("products.bulk_sku_edit")}
            </Button>
            <Button variant="outline" size="sm" disabled={bulkBusy} onClick={printSelectedLabels}>
              <Printer className="h-3.5 w-3.5" /> {t("products.print_labels_btn")}
            </Button>
            <Button variant="ghost" size="sm" disabled={bulkBusy} onClick={clearSelection}>
              <X className="h-3.5 w-3.5" /> Clear
            </Button>
            <Button variant="destructive" size="sm" disabled={bulkBusy} onClick={() => setBulkDeleteOpen(true)}>
              <Trash className="h-3.5 w-3.5" /> Delete
            </Button>
          </div>
        </div>
      )}

      <DataTable
        data={products}
        columns={productColumns}
        keyExtractor={(r) => r.sku_key || r.id}
        loading={loading}
        pagination={{ page, pageSize, total, onPageChange: setPage }}
        rowActions={(row) => {
          const productTarget = row.product_id ? { ...row, id: row.product_id, title: row.product_title || row.title } : row;
          return (
          <>
            <Button
              variant="ghost" size="sm" className="h-7 w-7 p-0"
              title={row.status === "active" ? t("products.deactivate") : t("products.activate")}
              onClick={() => toggleStatus(productTarget)}
            >
              <Power className={`h-3.5 w-3.5 ${row.status === "active" ? "text-green-600" : "text-gray-400"}`} />
            </Button>
            <Button
              variant="ghost" size="sm" className="h-7 w-7 p-0"
              title={t("products.quick_pricing_btn")}
              onClick={() => openQuickPricing(row)}
            >
              <CurrencyDollar className="h-3.5 w-3.5 text-emerald-600" />
            </Button>
            <Button
              variant="ghost" size="sm" className="h-7 w-7 p-0"
              title={t("products.duplicate_action")}
              disabled={duplicatingId === productTarget.id}
              onClick={() => void duplicateProduct(productTarget)}
            >
              <Copy className="h-3.5 w-3.5 text-blue-600" />
            </Button>
            <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => openEdit(productTarget)}>
              <PencilSimple className="h-3.5 w-3.5 text-gray-500" />
            </Button>
            <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => openDelete(productTarget)}>
              <Trash className="h-3.5 w-3.5 text-red-500" />
            </Button>
          </>
          );
        }}
      />

      {/* Delete Confirm */}
      <Dialog open={quickPriceTarget !== null} onOpenChange={(o) => { if (!quickPriceSaving && !o) setQuickPriceTarget(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("products.quick_pricing_title")}</DialogTitle>
          </DialogHeader>
          {quickPriceTarget && (
            <div className="space-y-3 py-1">
              <div className="text-xs font-medium text-muted-foreground">{quickPriceTarget.label}</div>
              <div className="space-y-1">
                <Label className="text-xs">{t("products.quick_pricing_price")} *</Label>
                <Input type="number" min="0" step="0.01" value={quickPriceVal} onChange={(e) => setQuickPriceVal(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t("products.quick_pricing_compare")}</Label>
                <Input type="number" min="0" step="0.01" value={quickCompareVal} onChange={(e) => setQuickCompareVal(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t("products.quick_pricing_cost")}</Label>
                <Input type="number" min="0" step="0.01" value={quickCostVal} onChange={(e) => setQuickCostVal(e.target.value)} />
              </div>
              {Number(quickPriceVal) > 0 && Number(quickCostVal) > 0 && (
                <div className="rounded border bg-muted/30 px-3 py-2 text-xs flex items-center justify-between">
                  <span className="text-muted-foreground">{t("products.quick_pricing_margin")}</span>
                  <span className="font-mono font-semibold">
                    {(((Number(quickPriceVal) - Number(quickCostVal)) / Number(quickPriceVal)) * 100).toFixed(1)}%
                  </span>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setQuickPriceTarget(null)} disabled={quickPriceSaving}>{t("common.cancel")}</Button>
            <Button onClick={() => void saveQuickPricing()} disabled={quickPriceSaving || !quickPriceVal.trim()}>{t("common.save")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete Product"
        message={`Are you sure you want to delete "${deleteTarget?.title}"? This cannot be undone.`}
        onConfirm={confirmDelete}
        confirmLabel={deleting ? "Deleting..." : "Delete"}
        variant="danger"
      />

      <ConfirmDialog
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        title="Delete Selected Products"
        message={`Delete ${selectedCount} selected products? This cannot be undone.`}
        onConfirm={confirmBulkDelete}
        confirmLabel={bulkBusy ? "Deleting..." : "Delete selected"}
        variant="danger"
      />

      <Dialog
        open={bulkCatalogOpen}
        onOpenChange={(open) => {
          if (bulkBusy) return;
          setBulkCatalogOpen(open);
          if (!open) resetBulkCatalogForm();
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Bulk Edit Products</DialogTitle>
          </DialogHeader>
          <div className="space-y-5 py-2">
            <div className="rounded-md border bg-gray-50 px-3 py-2 text-sm text-gray-600">
              Apply changes to <span className="font-semibold text-gray-900">{selectedCount}</span> selected products.
            </div>

            <div className="space-y-2">
              <Label>Category</Label>
              <Select value={bulkCategoryId} onValueChange={setBulkCategoryId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={KEEP_CATEGORY_VALUE}>Keep existing category</SelectItem>
                  {categories.map((category) => (
                    <SelectItem key={category.id} value={category.id}>
                      {category.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-2 rounded-md border p-3">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={bulkVendorEnabled}
                    onChange={(event) => setBulkVendorEnabled(event.target.checked)}
                    className="h-4 w-4 rounded border-gray-300"
                  />
                  <span className="text-sm font-medium">Update vendor</span>
                </div>
                <Input
                  value={bulkVendor}
                  onChange={(event) => setBulkVendor(event.target.value)}
                  disabled={!bulkVendorEnabled}
                  placeholder="Empty clears vendor"
                />
              </label>

              <label className="space-y-2 rounded-md border p-3">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={bulkCollectionEnabled}
                    onChange={(event) => setBulkCollectionEnabled(event.target.checked)}
                    className="h-4 w-4 rounded border-gray-300"
                  />
                  <span className="text-sm font-medium">Update collection</span>
                </div>
                <Input
                  value={bulkCollection}
                  onChange={(event) => setBulkCollection(event.target.value)}
                  disabled={!bulkCollectionEnabled}
                  placeholder="Empty clears collection"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[150px_1fr]">
              <div className="space-y-2">
                <Label>Tags</Label>
                <Select value={bulkTagMode} onValueChange={(value) => setBulkTagMode(value as BulkTagMode)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="add">Add tags</SelectItem>
                    <SelectItem value="remove">Remove tags</SelectItem>
                    <SelectItem value="replace">Replace tags</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label className="text-transparent">Tag values</Label>
                <Textarea
                  value={bulkTags}
                  onChange={(event) => setBulkTags(event.target.value)}
                  placeholder="summer-sale, featured, B2B"
                  rows={3}
                />
                <p className="text-xs text-muted-foreground">Separate tags with commas or new lines. Leave empty to keep tags unchanged.</p>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkCatalogOpen(false)} disabled={bulkBusy}>Cancel</Button>
            <Button onClick={saveBulkCatalog} disabled={bulkBusy}>
              {bulkBusy ? "Saving..." : "Apply changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={bulkSkuOpen}
        onOpenChange={(open) => {
          if (bulkSkuBusy) return;
          setBulkSkuOpen(open);
          if (!open) resetBulkSkuForm();
        }}
      >
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("products.bulk_sku_edit")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="rounded-md border bg-gray-50 px-3 py-2 text-sm text-gray-600">
              {translate(locale, "products.bulk_sku_applying_hint", { count: selectedCount })}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-2 rounded-md border p-3">
                <Label>{t("products.bulk_price_rule")}</Label>
                <div className="grid grid-cols-[1fr_110px] gap-2">
                  <Select value={bulkSkuPriceMode} onValueChange={(v) => { setBulkSkuPriceMode(v as BulkRuleMode); setBulkSkuPreview(null); }}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{t("products.bulk_rule_none")}</SelectItem>
                      <SelectItem value="set">{t("products.bulk_rule_fixed")}</SelectItem>
                      <SelectItem value="increase_percent">{t("products.bulk_rule_increase_pct")}</SelectItem>
                      <SelectItem value="decrease_percent">{t("products.bulk_rule_decrease_pct")}</SelectItem>
                      <SelectItem value="increase_fixed">{t("products.bulk_rule_increase_fixed")}</SelectItem>
                      <SelectItem value="decrease_fixed">{t("products.bulk_rule_decrease_fixed")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    disabled={bulkSkuPriceMode === "none"}
                    value={bulkSkuPriceValue}
                    onChange={(e) => { setBulkSkuPriceValue(e.target.value); setBulkSkuPreview(null); }}
                    placeholder={t("products.bulk_number_placeholder")}
                  />
                </div>
              </div>

              <div className="space-y-2 rounded-md border p-3">
                <Label>{t("products.bulk_cost_rule")}</Label>
                <div className="grid grid-cols-[1fr_110px] gap-2">
                  <Select value={bulkSkuCostMode} onValueChange={(v) => { setBulkSkuCostMode(v as BulkRuleMode); setBulkSkuPreview(null); }}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{t("products.bulk_rule_none")}</SelectItem>
                      <SelectItem value="set">{t("products.bulk_rule_fixed")}</SelectItem>
                      <SelectItem value="increase_percent">{t("products.bulk_rule_increase_pct")}</SelectItem>
                      <SelectItem value="decrease_percent">{t("products.bulk_rule_decrease_pct")}</SelectItem>
                      <SelectItem value="increase_fixed">{t("products.bulk_rule_increase_fixed")}</SelectItem>
                      <SelectItem value="decrease_fixed">{t("products.bulk_rule_decrease_fixed")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    disabled={bulkSkuCostMode === "none"}
                    value={bulkSkuCostValue}
                    onChange={(e) => { setBulkSkuCostValue(e.target.value); setBulkSkuPreview(null); }}
                    placeholder={t("products.bulk_number_placeholder")}
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>{t("products.bulk_category_label")}</Label>
                <Select value={bulkSkuCategoryId} onValueChange={(v) => { setBulkSkuCategoryId(v); setBulkSkuPreview(null); }}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={KEEP_CATEGORY_VALUE}>{t("products.bulk_keep_category")}</SelectItem>
                    {categories.map((category) => (
                      <SelectItem key={category.id} value={category.id}>
                        {category.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>{t("products.bulk_tags_label")}</Label>
                <div className="grid grid-cols-[120px_1fr] gap-2">
                  <Select value={bulkSkuTagMode} onValueChange={(v) => { setBulkSkuTagMode(v as "none" | BulkTagMode); setBulkSkuPreview(null); }}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{t("products.bulk_rule_none")}</SelectItem>
                      <SelectItem value="add">{t("products.bulk_tag_add")}</SelectItem>
                      <SelectItem value="remove">{t("products.bulk_tag_remove")}</SelectItem>
                      <SelectItem value="replace">{t("products.bulk_tag_replace")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    disabled={bulkSkuTagMode === "none"}
                    value={bulkSkuTags}
                    onChange={(e) => { setBulkSkuTags(e.target.value); setBulkSkuPreview(null); }}
                    placeholder={t("products.bulk_tags_placeholder")}
                  />
                </div>
              </div>
            </div>

            {bulkSkuPreview && (
              <div className="space-y-2 rounded-md border bg-gray-50/60 p-3">
                <div className="text-xs font-medium text-gray-800">
                  {translate(locale, "products.bulk_preview_summary", {
                    changed: bulkSkuPreview.changed_skus,
                    total: bulkSkuPreview.total_skus,
                    products: bulkSkuPreview.affected_product_count,
                  })}
                </div>
                {bulkSkuPreview.warnings.map((w, idx) => (
                  <p key={idx} className="text-xs text-amber-700">{w}</p>
                ))}
                <div className="max-h-56 overflow-y-auto rounded border bg-white">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b bg-gray-50 text-left text-muted-foreground">
                        <th className="px-2.5 py-1.5">{t("products.bulk_preview_col_item")}</th>
                        <th className="px-2.5 py-1.5">{t("products.bulk_preview_col_price")}</th>
                        <th className="px-2.5 py-1.5">{t("products.bulk_preview_col_cost")}</th>
                        <th className="px-2.5 py-1.5">{t("products.bulk_category_label")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bulkSkuPreview.preview_rows.slice(0, 50).map((row) => (
                        <tr key={row.row_id} className="border-b last:border-0">
                          <td className="px-2.5 py-1.5">
                            <div className="font-medium">{row.product_title}{row.variant_title ? ` (${row.variant_title})` : ""}</div>
                            {row.sku && <div className="font-mono text-[11px] text-muted-foreground">{row.sku}</div>}
                          </td>
                          <td className="px-2.5 py-1.5 font-mono">
                            {row.current_price.toFixed(2)} → <span className="font-semibold text-blue-700">{row.next_price.toFixed(2)}</span>
                          </td>
                          <td className="px-2.5 py-1.5 font-mono">
                            {(row.current_cost ?? 0).toFixed(2)} → {(row.next_cost ?? 0).toFixed(2)}
                          </td>
                          <td className="px-2.5 py-1.5">{row.next_category_name || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkSkuOpen(false)} disabled={bulkSkuBusy}>{t("common.cancel")}</Button>
            <Button variant="outline" onClick={() => runBulkSkuEdit(false)} disabled={bulkSkuBusy}>
              {t("products.bulk_sku_preview")}
            </Button>
            <Button onClick={() => runBulkSkuEdit(true)} disabled={bulkSkuBusy}>
              {t("products.bulk_sku_apply")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create/Edit Dialog */}
      <Dialog open={editOpen} onOpenChange={(o) => { if (!saving) { if (o) { setEditOpen(true); } else { closeEditDialog(); } } }}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editTarget ? "Edit Product" : "New Product"}</DialogTitle>
          </DialogHeader>
          {editTarget && basicLoadState === "error" && (
            <div className="flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <span>{t("products.basic_load_failed")}{basicLoadError ? ` (${basicLoadError})` : ""}</span>
              <Button type="button" variant="outline" size="sm" onClick={() => loadBasicProduct(editTarget.id)}>
                <ArrowsClockwise className="h-3.5 w-3.5 mr-1" /> {t("products.retry_load")}
              </Button>
            </div>
          )}
          {conflictState && (
            <div className="space-y-3 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-900">
              <div className="flex items-center gap-2 font-semibold text-sm">
                <WarningCircle className="h-4 w-4 text-red-600" />
                {t("products.conflict_title")}
              </div>
              <p>{t("products.conflict_desc")}</p>
              <div className="overflow-x-auto rounded border border-red-200 bg-white">
                <table className="w-full text-left text-xs">
                  <thead className="border-b bg-red-50/50">
                    <tr>
                      <th className="px-2 py-1.5">{t("products.conflict_field")}</th>
                      <th className="px-2 py-1.5">{t("products.conflict_yours_old")}</th>
                      <th className="px-2 py-1.5">{t("products.conflict_server_now")}</th>
                      <th className="px-2 py-1.5">{t("products.conflict_proposed")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {conflictState.conflicts.map((item, idx) => (
                      <tr key={idx} className="border-b last:border-b-0">
                        <td className="px-2 py-1.5 font-mono">
                          {item.scope === "variant"
                            ? `${t("products.conflict_variant_prefix")} ${item.variant_label || item.variant_id || ""}: ${item.field}`
                            : item.field}
                        </td>
                        <td className="px-2 py-1.5">{item.expected ?? t("products.empty_value")}</td>
                        <td className="px-2 py-1.5 font-semibold text-blue-700">{item.current ?? t("products.empty_value")}</td>
                        <td className="px-2 py-1.5 font-semibold text-red-700">{item.proposed ?? t("products.empty_value")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => applyServerConflictValues(conflictState)}>
                  {t("products.conflict_use_server")}
                </Button>
                <Button type="button" size="sm" variant="destructive" disabled={saving} onClick={() => confirmOverwriteConflicts(conflictState)}>
                  {t("products.conflict_force_save")}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setConflictState(null)}>
                  {t("products.conflict_cancel")}
                </Button>
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 gap-4 py-4">
            {/* Basic fields */}
            <div className="space-y-2">
              <Label>Title *</Label>
              <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>Title (EN)</Label>
              <Input value={form.title_en} onChange={(e) => setForm({ ...form, title_en: e.target.value })} />
            </div>
            <div className="col-span-2 space-y-2">
              <Label>Description</Label>
              <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={3} />
            </div>
            <div className="col-span-2 space-y-2">
              <Label>Description (EN)</Label>
              <Textarea value={form.description_en} onChange={(e) => setForm({ ...form, description_en: e.target.value })} rows={3} />
            </div>

            {/* Portuguese Content */}
            <div className="col-span-2 mt-2 mb-1">
              <h3 className="text-sm font-semibold text-gray-700 border-b pb-1">🇵🇹 Conteúdo em Português</h3>
            </div>
            <div className="space-y-2">
              <Label>Title (PT)</Label>
              <Input value={form.title_pt} onChange={(e) => setForm({ ...form, title_pt: e.target.value })} placeholder="Título em português" />
            </div>
            <div className="space-y-2">
              <Label>Meta Title (PT)</Label>
              <Input value={form.meta_title_pt} onChange={(e) => setForm({ ...form, meta_title_pt: e.target.value })} placeholder="Meta título em português" />
            </div>
            <div className="col-span-2 space-y-2">
              <Label>Description (PT)</Label>
              <Textarea value={form.description_pt} onChange={(e) => setForm({ ...form, description_pt: e.target.value })} rows={3} placeholder="Descrição em português" />
            </div>
            <div className="col-span-2 space-y-2">
              <Label>Meta Description (PT)</Label>
              <Textarea value={form.meta_description_pt} onChange={(e) => setForm({ ...form, meta_description_pt: e.target.value })} rows={2} placeholder="Meta descrição em português" />
            </div>
            <div className="space-y-2">
              <Label>Price *</Label>
              {hasVariants ? (
                <>
                  <Input type="text" value={variants.length > 0 ? "自动取最低规格价" : form.price} disabled className="text-gray-400" />
                  <p className="text-xs text-muted-foreground">启用多规格后，价格由规格变体决定，此处自动展示最低价</p>
                </>
              ) : (
                <Input type="number" min="0" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
              )}
            </div>
            <div className="space-y-2">
              <Label>Cost Price</Label>
              <Input type="number" min="0" step="0.01" value={form.cost_price} onChange={(e) => setForm({ ...form, cost_price: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>Compare-at Price</Label>
              <Input type="number" min="0" step="0.01" value={form.compare_at_price} onChange={(e) => setForm({ ...form, compare_at_price: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>Category</Label>
              <Select value={form.category_id} onValueChange={(v) => setForm({ ...form, category_id: v })} disabled={categories.length === 0}>
                <SelectTrigger><SelectValue placeholder="Select category" /></SelectTrigger>
                <SelectContent>
                  {categories.length === 0 ? (
                    <div className="px-2 py-4 text-sm text-muted-foreground text-center space-y-2">
                      <p>尚未创建任何分类</p>
                      <Link href="/admin/categories" className="text-blue-600 underline text-xs">前往分类管理 →</Link>
                    </div>
                  ) : (
                    categories.map((c) => (
                      <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Type</Label>
              <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {productTypeOptions.map((type) => (
                    <SelectItem key={type.code} value={type.code}>
                      {productTypeLabel(type.code)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>{t("products.lifecycle_label")}</Label>
              <Select
                value={form.publish_status || "published"}
                onValueChange={(v) =>
                  setForm({
                    ...form,
                    publish_status: v,
                    status: v === "published" ? "active" : "inactive",
                  })
                }
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="draft">{t("products.lifecycle_draft")}</SelectItem>
                  <SelectItem value="in_review">{t("products.lifecycle_in_review")}</SelectItem>
                  <SelectItem value="scheduled">{t("products.lifecycle_scheduled")}</SelectItem>
                  <SelectItem value="published">{t("products.lifecycle_published")}</SelectItem>
                  <SelectItem value="archived">{t("products.lifecycle_archived")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {form.publish_status === "scheduled" && (
              <div className="space-y-2">
                <Label>{t("products.scheduled_at")}</Label>
                <Input
                  type="datetime-local"
                  value={form.scheduled_publish_at}
                  onChange={(e) => setForm({ ...form, scheduled_publish_at: e.target.value })}
                />
              </div>
            )}
            {form.publish_status === "archived" && (
              <div className="col-span-2 space-y-2">
                <Label>{t("products.archive_redirect_label")}</Label>
                <Input
                  value={archiveRedirectTo}
                  onChange={(e) => setArchiveRedirectTo(e.target.value)}
                  placeholder={t("products.archive_redirect_placeholder")}
                />
              </div>
            )}
            <div className="space-y-2">
              <Label>{t("products.slug_label")}</Label>
              <Input
                value={form.slug}
                onChange={(e) => setForm({ ...form, slug: e.target.value })}
                placeholder={t("products.slug_placeholder")}
              />
            </div>
            {(() => {
              const missing: string[] = [];
              if (!form.title_pt.trim() || !form.description_pt.trim()) missing.push("PT");
              if (!form.meta_title.trim() || !form.meta_description.trim()) missing.push("SEO");
              const hasCost = Number(form.cost_price || 0) > 0 || (hasVariants && variants.length > 0 && variants.every((v) => Number(v.cost || 0) > 0 || Number(form.cost_price || 0) > 0));
              if (!hasCost) missing.push("Cost");
              if (!form.image_key.trim() && productImages.length === 0) missing.push("Media");
              return missing.length > 0 ? (
                <div className="col-span-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  {t("products.readiness_missing")}: {missing.join(", ")}
                </div>
              ) : null;
            })()}
            <div className="space-y-2">
              <Label>Duration</Label>
              <Input value={form.duration} onChange={(e) => setForm({ ...form, duration: e.target.value })} placeholder="e.g. 30min" />
            </div>
            <div className="space-y-2">
              <Label>Delivery Method</Label>
              <DeliveryMethodPicker
                value={form.delivery_method}
                productType={form.type}
                onChange={(v) => setForm({ ...form, delivery_method: v })}
              />
            </div>
            <div className="space-y-2">
              <Label>Attribute Unit</Label>
              <Input value={form.attribute_unit} onChange={(e) => setForm({ ...form, attribute_unit: e.target.value })} placeholder="e.g. per user" />
            </div>
            <div className="space-y-2">
              <Label>Barcode</Label>
              <Input value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>Vendor</Label>
              <Input value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>Collection</Label>
              <Input value={form.collection} onChange={(e) => setForm({ ...form, collection: e.target.value })} />
            </div>
            <div className="col-span-2 space-y-2">
              <Label>Tags</Label>
              <Input value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>SEO Title</Label>
              <Input value={form.meta_title} onChange={(e) => setForm({ ...form, meta_title: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>SEO Description</Label>
              <Input value={form.meta_description} onChange={(e) => setForm({ ...form, meta_description: e.target.value })} />
            </div>

            {/* Variants editor */}
            <div className="col-span-2 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Label>规格 (variants)</Label>
                  {/* 多规格开关 */}
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={hasVariants}
                      disabled={variantsLoadState !== "loaded"}
                      onChange={(e) => {
                        setHasVariants(e.target.checked);
                        if (!e.target.checked) {
                          setVariants([]);
                          // 关闭多规格时清空价格让用户重新输入，或保留原价
                        }
                      }}
                      className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                    />
                    <span className="text-xs text-muted-foreground">启用多规格</span>
                  </label>
                </div>
                {hasVariants && variantsLoadState === "loaded" && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setVariants((prev) => [
                        ...prev,
                        { ...EMPTY_VARIANT, price: form.price || "0", is_default: prev.length === 0 },
                      ])
                    }
                  >
                    <Plus className="h-3.5 w-3.5 mr-1" /> 新增规格
                  </Button>
                )}
              </div>
              {variantsLoadState === "loading" ? (
                <p className="text-xs text-muted-foreground">{t("products.section_loading")}</p>
              ) : variantsLoadState === "error" ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  <span>{t("products.variants_load_failed")}{variantsLoadError ? ` (${variantsLoadError})` : ""}</span>
                  {editTarget && (
                    <Button type="button" variant="outline" size="sm" onClick={() => loadProductVariants(editTarget.id)}>
                      <ArrowsClockwise className="h-3.5 w-3.5 mr-1" /> {t("products.retry_load")}
                    </Button>
                  )}
                </div>
              ) : !hasVariants ? (
                <p className="text-xs text-muted-foreground">未启用多规格。如需不同版本/属性定价，请开启上方开关。</p>
              ) : variants.length === 0 ? (
                <p className="text-xs text-muted-foreground">已启用多规格，请点击“新增规格”添加变体（每条规格独立的价格、库存、属性）。</p>
              ) : (
                <div className="space-y-3">
                  <div className="rounded-md border bg-white p-3">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-medium">Variant bulk tools</div>
                        <p className="text-xs text-muted-foreground">Apply shared values to all variants, then adjust individual rows.</p>
                      </div>
                      <Button type="button" variant="ghost" size="sm" onClick={resetVariantBulkTools}>
                        <X className="h-3.5 w-3.5" /> Clear tools
                      </Button>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <div className="flex gap-1">
                        <Input type="number" min="0" step="0.01" placeholder="Price" value={variantBulkPrice} onChange={(e) => setVariantBulkPrice(e.target.value)} />
                        <Button type="button" variant="outline" size="sm" disabled={!variantBulkPrice} onClick={() => applyVariantBulkValue("price", variantBulkPrice)}>Apply</Button>
                      </div>
                      <div className="flex gap-1">
                        <Input type="number" min="0" step="0.01" placeholder="Compare-at" value={variantBulkCompareAt} onChange={(e) => setVariantBulkCompareAt(e.target.value)} />
                        <Button type="button" variant="outline" size="sm" onClick={() => applyVariantBulkValue("compare_at_price", variantBulkCompareAt)}>Apply</Button>
                      </div>
                      <div className="flex gap-1">
                        <Input type="number" min="0" step="0.01" placeholder="Cost" value={variantBulkCost} onChange={(e) => setVariantBulkCost(e.target.value)} />
                        <Button type="button" variant="outline" size="sm" onClick={() => applyVariantBulkValue("cost", variantBulkCost)}>Apply</Button>
                      </div>
                      {!editTarget && (
                        <div className="flex gap-1">
                          <Input type="number" min="0" placeholder="Stock" value={variantBulkStock} onChange={(e) => setVariantBulkStock(e.target.value)} />
                          <Button type="button" variant="outline" size="sm" disabled={!variantBulkStock} onClick={() => applyVariantBulkValue("stock", variantBulkStock)}>Apply</Button>
                        </div>
                      )}
                      <div className="flex gap-1">
                        <Input type="number" step="0.01" placeholder="Weight" value={variantBulkWeight} onChange={(e) => setVariantBulkWeight(e.target.value)} />
                        <Button type="button" variant="outline" size="sm" onClick={() => {
                          applyVariantBulkValue("weight", variantBulkWeight);
                          applyVariantBulkValue("weight_unit", variantBulkWeightUnit);
                        }}>Apply</Button>
                      </div>
                      <Input placeholder="Weight unit" value={variantBulkWeightUnit} onChange={(e) => setVariantBulkWeightUnit(e.target.value)} />
                      <div className="flex gap-1 sm:col-span-2">
                        <Input placeholder="SKU prefix, e.g. SHIRT-BLACK" value={variantSkuPrefix} onChange={(e) => setVariantSkuPrefix(e.target.value)} />
                        <Button type="button" variant="outline" size="sm" onClick={generateVariantSkus}>Generate SKUs</Button>
                      </div>
                    </div>
                  </div>
                  {variants.map((v, i) => (
                    <div key={i} className="rounded-md border bg-gray-50/40 p-3">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-xs font-medium text-muted-foreground">规格 #{i + 1}</span>
                        {editTarget?.id && v.id ? (
                          <Link className="ml-auto" href={`/admin/inventory?product_id=${encodeURIComponent(editTarget.id)}&variant_id=${encodeURIComponent(v.id)}&action=adjust`}>
                            <Button type="button" variant="outline" size="sm" className="h-7 px-2">
                              <Package className="h-3.5 w-3.5 mr-1" /> Stock
                            </Button>
                          </Link>
                        ) : null}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-red-500"
                          onClick={() => setVariants(variants.filter((_, idx) => idx !== i))}
                        >
                          <Trash className="h-3.5 w-3.5 mr-1" /> 删除
                        </Button>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="space-y-1">
                          <Label className="text-xs text-muted-foreground">标题</Label>
                          <Input value={v.title} onChange={(e) => {
                            const next = [...variants]; next[i] = { ...v, title: e.target.value }; setVariants(next);
                          }} />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs text-muted-foreground">SKU</Label>
                          <Input value={v.sku} onChange={(e) => {
                            const next = [...variants]; next[i] = { ...v, sku: e.target.value }; setVariants(next);
                          }} />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs text-muted-foreground">价格</Label>
                          <Input type="number" min="0" step="0.01" value={v.price} onChange={(e) => {
                            const next = [...variants]; next[i] = { ...v, price: e.target.value }; setVariants(next);
                          }} />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs text-muted-foreground">库存</Label>
                          <Input
                            type="number"
                            value={v.stock}
                            disabled={Boolean(editTarget)}
                            onChange={(e) => {
                              const next = [...variants]; next[i] = { ...v, stock: e.target.value }; setVariants(next);
                            }}
                          />
                        </div>
                      </div>
                      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <Input placeholder="属性 1 (如 颜色: 红)" value={v.option1} onChange={(e) => {
                          const next = [...variants]; next[i] = { ...v, option1: e.target.value }; setVariants(next);
                        }} />
                        <Input placeholder="属性 2 (如 尺寸: L)" value={v.option2} onChange={(e) => {
                          const next = [...variants]; next[i] = { ...v, option2: e.target.value }; setVariants(next);
                        }} />
                        <Input placeholder="属性 3" value={v.option3} onChange={(e) => {
                          const next = [...variants]; next[i] = { ...v, option3: e.target.value }; setVariants(next);
                        }} />
                      </div>
                      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <Input placeholder="Barcode" value={v.barcode} onChange={(e) => updateVariantAt(i, { barcode: e.target.value })} />
                        <Input type="number" min="0" step="0.01" placeholder="Compare-at price" value={v.compare_at_price} onChange={(e) => updateVariantAt(i, { compare_at_price: e.target.value })} />
                        <Input type="number" min="0" step="0.01" placeholder="Cost" value={v.cost} onChange={(e) => updateVariantAt(i, { cost: e.target.value })} />
                      </div>
                      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_90px_160px]">
                        <Input type="number" min="0" step="0.01" placeholder="Weight" value={v.weight} onChange={(e) => updateVariantAt(i, { weight: e.target.value })} />
                        <Input placeholder="kg" value={v.weight_unit} onChange={(e) => updateVariantAt(i, { weight_unit: e.target.value })} />
                        <label className="flex items-center gap-2 rounded-md border bg-white px-3 py-2 text-xs text-muted-foreground">
                          <input
                            type="radio"
                            name="default-variant"
                            checked={v.is_default}
                            onChange={() => markDefaultVariant(i)}
                          />
                          Default variant
                        </label>
                      </div>
                      <Input className="mt-2" placeholder="Variant image URL" value={v.image} onChange={(e) => updateVariantAt(i, { image: e.target.value })} />
                    </div>
                  ))}
                </div>
              )}
            </div>

            {!editTarget && form.type === "physical" && locationTargets.length > 0 && (
              <div className="col-span-2 grid grid-cols-1 gap-3 rounded-lg border p-3 bg-gray-50/40 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs">{t("products.initial_location_label")}</Label>
                  <Select value={createLocationKey} onValueChange={setCreateLocationKey}>
                    <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {locationTargets.map((loc) => (
                        <SelectItem key={loc.key} value={loc.key}>{loc.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {!hasVariants && (
                  <div className="space-y-1">
                    <Label className="text-xs">{t("products.initial_stock_label")}</Label>
                    <Input
                      type="number"
                      min="0"
                      className="h-9 text-xs"
                      value={createSingleStock}
                      onChange={(e) => setCreateSingleStock(e.target.value)}
                    />
                  </div>
                )}
              </div>
            )}

            {editTarget && form.type === "physical" && (
              <div className="col-span-2 space-y-3 rounded-lg border p-3 bg-gray-50/40">
                <div>
                  <Label className="text-sm font-medium">{t("products.location_inventory_title")}</Label>
                  <p className="text-xs text-muted-foreground mt-0.5">{t("products.location_stock_hint")}</p>
                </div>

                {locationInventoryRows.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t("products.no_location_stock")}</p>
                ) : (
                  <div className="space-y-2">
                    {locationInventoryRows.map((row) => {
                      const draft = inventoryDrafts[row.id] ?? { targetStock: String(row.stock ?? 0), note: "", idemKey: "" };
                      const skuName = row.variants
                        ? [row.variants.title, row.variants.sku].filter(Boolean).join(" / ")
                        : "—";
                      const isUnattributed = !row.warehouse_id && !row.store_id;
                      return (
                        <div key={row.id} className="grid grid-cols-1 gap-2 rounded border bg-white p-2 sm:grid-cols-12 items-center">
                          <div className="sm:col-span-4 text-xs">
                            <div className="font-medium flex items-center gap-1.5">
                              <span>{row.location_label || t("inventory.location_unattributed")}</span>
                              {isUnattributed && (
                                <Badge variant="outline" className="text-[10px] border-amber-300 text-amber-700">
                                  {t("inventory.location_unattributed")}
                                </Badge>
                              )}
                            </div>
                            <div className="text-muted-foreground font-mono">{skuName}</div>
                          </div>
                          <div className="sm:col-span-3">
                            <Input
                              type="number"
                              min="0"
                              disabled={isUnattributed}
                              value={draft.targetStock}
                              onChange={(e) => setInventoryDrafts((prev) => ({
                                ...prev,
                                [row.id]: { ...draft, targetStock: e.target.value },
                              }))}
                            />
                          </div>
                          <div className="sm:col-span-5">
                            <Input
                              disabled={isUnattributed}
                              placeholder={t("products.adjust_note")}
                              value={draft.note}
                              onChange={(e) => setInventoryDrafts((prev) => ({
                                ...prev,
                                [row.id]: { ...draft, note: e.target.value },
                              }))}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {locationTargets.length > 0 && (
                  <div className="grid grid-cols-1 gap-2 border-t pt-2 sm:grid-cols-12 items-end">
                    <div className="sm:col-span-4 space-y-1">
                      <Label className="text-xs">{t("products.adjust_location_label")}</Label>
                      <Select value={newAdjustLocationKey} onValueChange={setNewAdjustLocationKey}>
                        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {locationTargets.map((loc) => (
                            <SelectItem key={loc.key} value={loc.key}>{loc.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {hasVariants && variants.some((v) => v.id) && (
                      <div className="sm:col-span-3 space-y-1">
                        <Label className="text-xs">{t("products.adjust_sku_label")}</Label>
                        <Select value={newAdjustVariantId} onValueChange={setNewAdjustVariantId}>
                          <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__default__">—</SelectItem>
                            {variants.filter((v) => v.id).map((v) => (
                              <SelectItem key={v.id} value={v.id!}>{v.title || v.sku || v.id}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    <div className="sm:col-span-2 space-y-1">
                      <Label className="text-xs">{t("products.adjust_target_stock")}</Label>
                      <Input
                        type="number"
                        min="0"
                        className="h-8 text-xs"
                        value={newAdjustTargetStock}
                        onChange={(e) => setNewAdjustTargetStock(e.target.value)}
                      />
                    </div>
                    <div className="sm:col-span-3 space-y-1">
                      <Label className="text-xs">{t("products.adjust_note")}</Label>
                      <Input
                        className="h-8 text-xs"
                        value={newAdjustNote}
                        onChange={(e) => setNewAdjustNote(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {editTarget && (
              <div className="col-span-2 space-y-3 rounded-lg border p-3 bg-gray-50/40">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label className="text-sm font-medium">{t("products.supplier_quotes_title")}</Label>
                  {supplierQuotes.length > 0 && (
                    <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={syncCostFromPreferredQuotes}>
                      <ArrowsClockwise className="h-3.5 w-3.5 mr-1" /> {t("products.sync_preferred_cost")}
                    </Button>
                  )}
                </div>
                {supplierQuotes.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t("products.supplier_quotes_empty")}</p>
                ) : (
                  <div className="space-y-1.5">
                    {supplierQuotes.map((q) => (
                      <div key={q.id} className="flex flex-wrap items-center justify-between gap-2 rounded border bg-white px-2.5 py-1.5 text-xs">
                        <div>
                          <div className="font-medium flex items-center gap-1.5">
                            <span>{q.supplier_name} ({q.supplier_code})</span>
                            {q.is_preferred && <Badge className="text-[10px]">{t("suppliers.sourcing_preferred")}</Badge>}
                            {q.is_lowest_price && (
                              <Badge variant="secondary" className="text-[10px] text-green-700 bg-green-50">
                                {t("suppliers.sourcing_lowest_badge")} ({q.currency})
                              </Badge>
                            )}
                            {q.is_effective === false && (
                              <Badge variant="outline" className="text-[10px] text-amber-700 border-amber-300 bg-amber-50">
                                {t("suppliers.sourcing_scheduled_badge")}
                                {q.effective_from ? ` ${new Date(q.effective_from).toISOString().slice(0, 10)}` : ""}
                              </Badge>
                            )}
                          </div>
                          <div className="text-muted-foreground font-mono">
                            {q.variant_sku || q.variant_title || "—"} · {q.purchase_unit}×{q.pack_size} = {q.unit_price} {q.currency}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold">{q.base_unit_price.toFixed(2)} {q.currency}</span>
                          {!q.is_preferred && (
                            <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => setPreferredProductQuote(q.id)}>
                              {t("suppliers.sourcing_set_preferred")}
                            </Button>
                          )}
                          {q.is_effective !== false && (
                            <Link href={`/admin/purchase-orders?supplier_id=${encodeURIComponent(q.supplier_id)}&quote_id=${encodeURIComponent(q.id)}`}>
                              <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-[11px]">
                                {t("suppliers.sourcing_create_po")}
                              </Button>
                            </Link>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {activeSupplierList.length > 0 && (
                  <div className="grid grid-cols-1 gap-2 border-t pt-2 sm:grid-cols-12 items-end">
                    <div className="sm:col-span-3 space-y-1">
                      <Label className="text-xs">{t("products.supplier_select")}</Label>
                      <Select value={quoteDraft.supplier_id} onValueChange={(val) => setQuoteDraft((p) => ({ ...p, supplier_id: val }))}>
                        <SelectTrigger className="h-8 text-xs"><SelectValue placeholder={t("products.supplier_select")} /></SelectTrigger>
                        <SelectContent>
                          {activeSupplierList.map((s) => (
                            <SelectItem key={s.id} value={s.id}>{s.code} · {s.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {hasVariants && variants.some((v) => v.id) && (
                      <div className="sm:col-span-2 space-y-1">
                        <Label className="text-xs">{t("products.adjust_sku_label")}</Label>
                        <Select value={quoteDraft.variant_id} onValueChange={(val) => setQuoteDraft((p) => ({ ...p, variant_id: val }))}>
                          <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__default__">—</SelectItem>
                            {variants.filter((v) => v.id).map((v) => (
                              <SelectItem key={v.id} value={v.id!}>{v.title || v.sku || v.id}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    <div className="sm:col-span-2 space-y-1">
                      <Label className="text-xs">{t("suppliers.sourcing_unit")}</Label>
                      <Input className="h-8 text-xs" value={quoteDraft.purchase_unit} onChange={(e) => setQuoteDraft((p) => ({ ...p, purchase_unit: e.target.value }))} />
                    </div>
                    <div className="sm:col-span-1 space-y-1">
                      <Label className="text-xs">{t("suppliers.sourcing_pack_size")}</Label>
                      <Input type="number" min="1" className="h-8 text-xs" value={quoteDraft.pack_size} onChange={(e) => setQuoteDraft((p) => ({ ...p, pack_size: e.target.value }))} />
                    </div>
                    <div className="sm:col-span-2 space-y-1">
                      <Label className="text-xs">{t("suppliers.sourcing_pack_price")}</Label>
                      <Input type="number" min="0" step="0.01" className="h-8 text-xs" value={quoteDraft.unit_price} onChange={(e) => setQuoteDraft((p) => ({ ...p, unit_price: e.target.value }))} />
                    </div>
                    <div className="sm:col-span-2">
                      <Button type="button" size="sm" className="h-8 w-full text-xs" disabled={quoteAdding} onClick={addProductSupplierQuote}>
                        {t("suppliers.sourcing_add")}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Image upload */}
            <div className="col-span-2 space-y-2">
              <Label>商品图片</Label>
              <div className="flex items-center gap-3">
                {form.image_key ? (
                  <div className="relative h-20 w-20 overflow-hidden rounded-md border bg-gray-50">
                    {/* 用 background-image 避免 next/image 在 admin 内可能的 domain 配置问题 */}
                    <div
                      className="h-full w-full bg-contain bg-center bg-no-repeat"
                      style={{ backgroundImage: `url(${form.image_key})` }}
                    />
                    <button
                      type="button"
                      onClick={() => setForm({ ...form, image_key: "" })}
                      className="absolute right-0 top-0 rounded-bl bg-black/60 px-1 text-xs text-white"
                      aria-label="Remove image"
                    >
                      ×
                    </button>
                  </div>
                ) : (
                  <div className="flex h-20 w-20 items-center justify-center rounded-md border border-dashed bg-gray-50 text-gray-400">
                    <ImageIcon className="h-6 w-6" />
                  </div>
                )}
                <label className="flex-1 cursor-pointer">
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleImageUpload(f);
                      e.target.value = "";
                    }}
                  />
                  <span className="inline-flex items-center gap-2 rounded-md border bg-white px-3 py-2 text-sm hover:bg-gray-50">
                    <Upload className="h-4 w-4" />
                    {uploadingImage ? "上传中..." : form.image_key ? "替换图片" : "上传图片"}
                  </span>
                  <p className="mt-1 text-xs text-muted-foreground">JPG / PNG / WebP / GIF · ≤ 5MB</p>
                </label>
              </div>
            </div>

            <div className="col-span-2 space-y-3">
              <div className="flex items-center justify-between">
                <Label>商品图库</Label>
                {imagesLoadState === "loaded" && (
                  <div className="flex gap-2">
                    {form.image_key && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setProductImages((prev) => [
                          ...prev,
                          { ...EMPTY_PRODUCT_IMAGE, src: form.image_key, original_url: form.image_key, position: prev.length + 1 },
                        ])}
                      >
                        使用主图
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setProductImages((prev) => [
                        ...prev,
                        { ...EMPTY_PRODUCT_IMAGE, position: prev.length + 1 },
                      ])}
                    >
                      <Plus className="h-3.5 w-3.5 mr-1" /> 添加图片
                    </Button>
                  </div>
                )}
              </div>
              {imagesLoadState === "loading" ? (
                <p className="text-xs text-muted-foreground">{t("products.section_loading")}</p>
              ) : imagesLoadState === "error" ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  <span>{t("products.images_load_failed")}{imagesLoadError ? ` (${imagesLoadError})` : ""}</span>
                  {editTarget && (
                    <Button type="button" variant="outline" size="sm" onClick={() => loadProductImages(editTarget.id)}>
                      <ArrowsClockwise className="h-3.5 w-3.5 mr-1" /> {t("products.retry_load")}
                    </Button>
                  )}
                </div>
              ) : productImages.length === 0 ? (
                <p className="text-xs text-muted-foreground">暂无详情图。导入的 Shopify 图片会显示在这里，也可以手动添加图片 URL。</p>
              ) : (
                <div className="space-y-2">
                  {productImages.map((image, index) => (
                    <div key={image.id || index} className="grid grid-cols-1 gap-2 rounded-md border bg-gray-50/50 p-3 sm:grid-cols-[72px_1fr_160px_80px]">
                      <div className="h-16 w-16 overflow-hidden rounded border bg-white">
                        {image.src ? (
                          <div className="h-full w-full bg-contain bg-center bg-no-repeat" style={{ backgroundImage: `url(${image.src})` }} />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-gray-300">
                            <ImageIcon className="h-5 w-5" />
                          </div>
                        )}
                      </div>
                      <div className="space-y-2">
                        <Input placeholder="Image URL" value={image.src} onChange={(e) => updateProductImageAt(index, { src: e.target.value, original_url: image.original_url || e.target.value })} />
                        <Input placeholder="Alt text" value={image.alt} onChange={(e) => updateProductImageAt(index, { alt: e.target.value })} />
                      </div>
                      <div className="space-y-2">
                        <select
                          className="h-9 w-full rounded-md border bg-white px-2 text-sm"
                          value={image.variant_id}
                          onChange={(e) => updateProductImageAt(index, { variant_id: e.target.value })}
                        >
                          <option value="">所有变体</option>
                          {variants.filter((variant) => variant.id).map((variant, variantIndex) => (
                            <option key={variant.id} value={variant.id}>
                              {variant.title || variant.sku || `Variant ${variantIndex + 1}`}
                            </option>
                          ))}
                        </select>
                        <div className="rounded-md border bg-white px-2 py-2 text-xs text-muted-foreground">
                          {image.mirror_status || t("products.mirror_skipped")}
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-red-500"
                        onClick={() => setProductImages((prev) => prev.filter((_, i) => i !== index))}
                      >
                        <Trash className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          {editTarget && (
            <div className="pt-2">
              <EntityTimelineCard entityType="product" entityId={editTarget.id} />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={closeEditDialog} disabled={saving}>Cancel</Button>
            <Button onClick={() => saveProduct()} disabled={saving}>
              {saving ? "Saving..." : (editTarget ? "Update" : "Create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
