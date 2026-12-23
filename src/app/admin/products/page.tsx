"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Copy, CurrencyDollar, Download, PencilSimple, Plus, Power, Trash, Upload } from "@phosphor-icons/react";
import { useI18n } from "@/contexts/i18n-context";
import { translate } from "@/i18n";
import { apiFetch } from "@/lib/client-api";
import { formatMoney } from "@/lib/format";
import { openPrintableBarcodeLabels } from "@/lib/barcode-label-print";
import type { ApiProductType } from "@/config/product-types";
import { Button } from "@/components/ui/button";
import { PageHeader, DataTable, FilterBar, ConfirmDialog } from "../_components";
import { mapCatalogViewForQuery, parseAdminProductsUrlParams } from "./product-editor-state";
import {
  DEFAULT_VIEW_COUNTS,
  FALLBACK_PRODUCT_TYPES,
  buildSelectionScopePayload,
  requestProductJson,
  type ActiveSupplierOption,
  type CatalogGranularity,
  type Category,
  type Product,
  type ProductViewCounts,
  type ProductViewKey,
  type SavedViewItem,
} from "./product-catalog-helpers";
import { buildProductColumns } from "./_components/product-columns";
import { ProductBulkActionBar, ProductViewToolbar } from "./_components/ProductViewToolbar";
import { BulkCatalogEditDialog, BulkSkuEditDialog, QuickPricingDialog } from "./_components/ProductBulkDialogs";
import { ProductEditDialog } from "./_components/ProductEditDialog";
import { useProductEditor } from "./_components/useProductEditor";

function ProductsUrlSync({ onSync }: { onSync: (parsed: ReturnType<typeof parseAdminProductsUrlParams>) => void }) {
  const searchParams = useSearchParams();
  const searchString = searchParams.toString();
  useEffect(() => { onSync(parseAdminProductsUrlParams(searchString)); }, [searchString, onSync]);
  return null;
}

export default function AdminProductsPage() {
  const { t, locale } = useI18n();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [categories, setCategories] = useState<Category[]>([]);
  const [productTypes, setProductTypes] = useState<ApiProductType[]>([]);
  const [activeSupplierList, setActiveSupplierList] = useState<ActiveSupplierOption[]>([]);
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
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [quickPriceRow, setQuickPriceRow] = useState<Product | null>(null);

  const applyUrlParams = useCallback((parsed: ReturnType<typeof parseAdminProductsUrlParams>) => {
    let filterChanged = false;
    if (parsed.view && Object.prototype.hasOwnProperty.call(DEFAULT_VIEW_COUNTS, parsed.view)) {
      setProductView(parsed.view as ProductViewKey);
      filterChanged = true;
    }
    if (parsed.search !== undefined) { setSearch(parsed.search); filterChanged = true; }
    if (parsed.granularity) { setGranularity(parsed.granularity); filterChanged = true; }
    if (parsed.type) { setTypeFilter(parsed.type); filterChanged = true; }
    if (parsed.status) { setStatusFilter(parsed.status); filterChanged = true; }
    if (parsed.category_id) { setCategoryFilter(parsed.category_id); filterChanged = true; }
    if (parsed.supplier_id) { setSupplierFilter(parsed.supplier_id); filterChanged = true; }
    if (filterChanged) setPage(1);
    if (parsed.edit && lastEditParamRef.current !== parsed.edit) {
      lastEditParamRef.current = parsed.edit;
      setPendingEditId(parsed.edit);
    }
  }, []);

  const fetchProducts = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ granularity, page: String(page), pageSize: String(pageSize) });
      if (search) params.set("search", search);
      if (productView !== "all") params.set("view", mapCatalogViewForQuery(granularity, productView));
      if (typeFilter !== "all") params.set("type", typeFilter);
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (categoryFilter !== "all") params.set("category_id", categoryFilter);
      if (supplierFilter !== "all") params.set("supplier_id", supplierFilter);
      const json = await requestProductJson<{
        data?: Product[]; total?: number; viewCounts?: Partial<ProductViewCounts>;
      }>(`/api/admin/products?${params}`, undefined, t("products.load_products_failed"));
      setProducts(json.data || []);
      setTotal(json.total || json.data?.length || 0);
      setViewCounts({ ...DEFAULT_VIEW_COUNTS, ...(json.viewCounts || {}) });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.load_products_failed"));
    } finally {
      setLoading(false);
    }
  }, [search, productView, typeFilter, statusFilter, categoryFilter, supplierFilter, page, granularity, t]);

  const fetchCategories = useCallback(async () => {
    try {
      const json = await requestProductJson<{ data?: Category[] }>("/api/admin/categories", undefined, t("products.load_categories_failed"));
      setCategories(json.data || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.load_categories_failed"));
    }
  }, [t]);

  const fetchProductTypes = useCallback(async () => {
    try {
      const json = await requestProductJson<{ data?: ApiProductType[] }>("/api/admin/product-types?active=true", undefined, t("products.load_types_failed"));
      setProductTypes(json.data || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.load_types_failed"));
      setProductTypes(FALLBACK_PRODUCT_TYPES);
    }
  }, [t]);

  const fetchSavedViews = useCallback(async () => {
    try {
      const res = await apiFetch("/api/admin/products/views?scope=products");
      const json = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(json.data)) setSavedViews(json.data);
    } catch (err) {
      console.warn("[admin/products] failed to load saved views:", err);
    }
  }, []);

  const editor = useProductEditor({
    t,
    locale,
    onSaved: () => void fetchProducts(),
    onClearPendingEdit: () => setPendingEditId(null),
    onSuppliersLoaded: setActiveSupplierList,
  });

  useEffect(() => { openEditRef.current = editor.openEdit; });
  useEffect(() => { if (pendingEditId) openEditRef.current?.({ id: pendingEditId } as Product); }, [pendingEditId]);
  useEffect(() => { fetchProducts(); }, [fetchProducts]);
  useEffect(() => { fetchCategories(); }, [fetchCategories]);
  useEffect(() => { fetchProductTypes(); }, [fetchProductTypes]);
  useEffect(() => { fetchSavedViews(); }, [fetchSavedViews]);
  useEffect(() => {
    apiFetch("/api/admin/suppliers?status=active")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => { if (json && Array.isArray(json.data)) setActiveSupplierList(json.data); })
      .catch((err) => console.warn("[admin/products] failed to load active suppliers:", err));
  }, []);
  useEffect(() => {
    setSelectedIds(new Set());
    setSelectedProductByRow(new Map());
    setSelectAllMatching(false);
    setExcludedMatchingIds(new Set());
  }, [search, productView, typeFilter, statusFilter, categoryFilter, supplierFilter, granularity]);

  const productTypeOptions = productTypes.length > 0 ? productTypes : FALLBACK_PRODUCT_TYPES;
  const productTypeLabel = (code: string) => productTypeOptions.find((type) => type.code === code)?.label || code;

  const visibleProductIds = products.map((product) => product.id);
  const isRowSelected = (id: string) => (selectAllMatching ? !excludedMatchingIds.has(id) : selectedIds.has(id));
  const allVisibleSelected = visibleProductIds.length > 0 && visibleProductIds.every((id) => isRowSelected(id));
  const selectedCount = selectAllMatching ? Math.max(0, total - excludedMatchingIds.size) : selectedIds.size;

  const toggleProductSelection = (id: string) => {
    const row = products.find((p) => p.id === id);
    const parentProductId = row?.product_id || row?.id || id;
    if (selectAllMatching) {
      setExcludedMatchingIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
      });
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const nextMap = new Map(selectedProductByRow);
      if (next.has(id)) { next.delete(id); nextMap.delete(id); }
      else { next.add(id); nextMap.set(id, parentProductId); }
      setSelectedProductByRow(nextMap);
      return next;
    });
  };

  const toggleVisibleSelection = () => {
    if (selectAllMatching) {
      setExcludedMatchingIds((prev) => {
        const next = new Set(prev);
        visibleProductIds.forEach((id) => (allVisibleSelected ? next.add(id) : next.delete(id)));
        return next;
      });
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const nextMap = new Map(selectedProductByRow);
      if (allVisibleSelected) {
        visibleProductIds.forEach((id) => { next.delete(id); nextMap.delete(id); });
      } else {
        products.forEach((row) => { next.add(row.id); nextMap.set(row.id, row.product_id || row.id); });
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

  const selectionScope = (forSkuAction: boolean) =>
    buildSelectionScopePayload({
      forSkuAction, selectAllMatching, granularity, excludedMatchingIds, selectedIds, selectedProductByRow,
      search, typeFilter, statusFilter, productView, categoryFilter, supplierFilter,
    });

  const createCurrentSavedView = async () => {
    const cleanName = saveViewName.trim();
    if (!cleanName) return;
    setSavingView(true);
    try {
      await requestProductJson(
        "/api/admin/products/views",
        {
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
        },
        t("products.saved_views_save_failed"),
      );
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
    setGranularity(item.filters.granularity === "sku" ? "sku" : "product");
    setProductView(
      item.filters.view && Object.prototype.hasOwnProperty.call(DEFAULT_VIEW_COUNTS, item.filters.view)
        ? (item.filters.view as ProductViewKey)
        : "all",
    );
    setTypeFilter(item.filters.type || "all");
    setStatusFilter(item.filters.status || "all");
    setCategoryFilter(item.filters.category_id || "all");
    setSupplierFilter(item.filters.supplier_id || "all");
    setSearch(item.filters.search || "");
    setPage(1);
  };

  const removeSavedView = async (id: string) => {
    try {
      const res = await apiFetch(`/api/admin/products/views?id=${encodeURIComponent(id)}&scope=products`, { method: "DELETE" });
      if (!res.ok) throw new Error(t("products.saved_views_delete_failed"));
      await fetchSavedViews();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.saved_views_delete_failed"));
    }
  };

  const duplicateProduct = async (target: Product) => {
    setDuplicatingId(target.id);
    try {
      const json = await requestProductJson<{ data?: { title?: string } }>(
        `/api/admin/products/${encodeURIComponent(target.id)}/duplicate`,
        { method: "POST" },
        t("products.duplicate_failed"),
      );
      toast.success(translate(locale, "products.duplicated_ok", { title: json.data?.title || target.title }));
      await fetchProducts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.duplicate_failed"));
    } finally {
      setDuplicatingId(null);
    }
  };

  const toggleStatus = async (p: Product) => {
    const targetStatus = p.status === "active" ? "draft" : "published";
    try {
      await requestProductJson(
        `/api/admin/products/${p.id}/lifecycle`,
        { method: "POST", body: JSON.stringify({ target_status: targetStatus }) },
        t("common.unexpected_error"),
      );
      const toastKey = targetStatus === "published" ? "products.published_toast" : "products.unpublished_toast";
      toast.success(translate(locale, toastKey, { title: p.title }));
      fetchProducts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.unexpected_error"));
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await requestProductJson(`/api/admin/products/${deleteTarget.id}`, { method: "DELETE" }, t("products.delete_failed"));
      toast.success(t("products.deleted_ok"));
      setDeleteOpen(false);
      setDeleteTarget(null);
      fetchProducts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.delete_failed"));
    } finally {
      setDeleting(false);
    }
  };

  const bulkSetStatus = async (status: "active" | "inactive" | "sold") => {
    if (selectedCount === 0) return;
    setBulkBusy(true);
    try {
      const json = await requestProductJson<{ data?: { updated?: number } }>(
        "/api/admin/products",
        { method: "PATCH", body: JSON.stringify({ action: "set_status", status, ...selectionScope(false) }) },
        t("products.bulk_update_failed"),
      );
      toast.success(translate(locale, "products.bulk_updated_count", { count: json.data?.updated ?? selectedCount }));
      clearSelection();
      fetchProducts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.bulk_update_failed"));
    } finally {
      setBulkBusy(false);
    }
  };

  const confirmBulkDelete = async () => {
    if (selectedCount === 0) return;
    setBulkBusy(true);
    try {
      const json = await requestProductJson<{ data?: { deleted?: number } }>(
        "/api/admin/products",
        { method: "PATCH", body: JSON.stringify({ action: "delete", ...selectionScope(false) }) },
        t("products.bulk_delete_failed"),
      );
      toast.success(translate(locale, "products.bulk_deleted_count", { count: json.data?.deleted ?? selectedCount }));
      setBulkDeleteOpen(false);
      clearSelection();
      fetchProducts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.bulk_delete_failed"));
    } finally {
      setBulkBusy(false);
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

  const productColumns = buildProductColumns(
    productTypeLabel,
    { visibleIds: visibleProductIds, allVisibleSelected, isSelected: isRowSelected, onToggleOne: toggleProductSelection, onToggleVisible: toggleVisibleSelection },
    t,
    locale,
    granularity,
  );

  return (
    <>
      <Suspense fallback={null}><ProductsUrlSync onSync={applyUrlParams} /></Suspense>

      <PageHeader
        title={t("admin.products")}
        description={t("admin.manage_products") || t("products.manage_catalog_desc")}
        actions={
          <div className="flex items-center gap-2">
            {categories.length === 0 && <span className="text-xs text-red-500">{t("products.create_category_first")}</span>}
            <Button size="sm" onClick={() => void editor.openEdit()} disabled={categories.length === 0}>
              <Plus className="h-4 w-4 mr-1.5" /> {t("products.new_product")}
            </Button>
          </div>
        }
      />

      <ProductViewToolbar
        t={t} locale={locale} granularity={granularity} productView={productView} viewCounts={viewCounts}
        onSwitchView={(view) => { setProductView(view); setStatusFilter("all"); setPage(1); }}
        onSwitchGranularity={(next) => { setGranularity(next); setPage(1); }}
        savedViews={savedViews} saveViewOpen={saveViewOpen} saveViewName={saveViewName} savingView={savingView}
        onSetSaveViewOpen={setSaveViewOpen} onSetSaveViewName={setSaveViewName}
        onCreateSavedView={createCurrentSavedView} onApplySavedView={applySavedView} onRemoveSavedView={removeSavedView}
      />

      <FilterBar
        searchValue={search}
        onSearchChange={(v) => { setSearch(v); setPage(1); }}
        searchPlaceholder={t("products.picker_placeholder")}
        filters={[
          {
            key: "type", label: t("products.filter_type_label"), value: typeFilter,
            options: [{ label: t("products.filter_all_types"), value: "all" }, ...productTypeOptions.map((type) => ({ label: type.label, value: type.code }))],
            onChange: (v) => { setTypeFilter(v); setPage(1); },
          },
          {
            key: "status", label: t("products.filter_status_label"), value: statusFilter,
            options: [
              { label: t("products.filter_all_statuses"), value: "all" },
              { label: t("products.status_active"), value: "active" },
              { label: t("products.status_inactive"), value: "inactive" },
              { label: t("products.status_sold"), value: "sold" },
            ],
            onChange: (v) => { setStatusFilter(v); setPage(1); },
          },
          {
            key: "category_id", label: t("products.filter_category_label"), value: categoryFilter,
            options: [{ label: t("products.filter_all_categories"), value: "all" }, ...categories.map((c) => ({ label: c.name, value: c.id }))],
            onChange: (v) => { setCategoryFilter(v); setPage(1); },
          },
          {
            key: "supplier_id", label: t("products.filter_supplier_label"), value: supplierFilter,
            options: [{ label: t("products.filter_all_suppliers"), value: "all" }, ...activeSupplierList.map((s) => ({ label: `${s.code} · ${s.name}`, value: s.id }))],
            onChange: (v) => { setSupplierFilter(v); setPage(1); },
          },
        ]}
        actions={
          <div className="flex gap-2">
            <Link href="/admin/products/import">
              <Button variant="outline" size="sm"><Upload className="h-3.5 w-3.5 mr-1" />{t("products.import_btn")}</Button>
            </Link>
            <Link href="/admin/products/export">
              <Button variant="outline" size="sm"><Download className="h-3.5 w-3.5 mr-1" />{t("products.export_btn")}</Button>
            </Link>
          </div>
        }
      />

      <ProductBulkActionBar
        t={t} locale={locale} selectedCount={selectedCount} total={total} selectAllMatching={selectAllMatching} bulkBusy={bulkBusy}
        onSelectAllMatching={() => { setSelectAllMatching(true); setExcludedMatchingIds(new Set()); }}
        onBulkSetStatus={bulkSetStatus}
        onOpenBulkCatalog={() => setBulkCatalogOpen(true)}
        onOpenBulkSku={() => setBulkSkuOpen(true)}
        onPrintSelectedLabels={printSelectedLabels}
        onClearSelection={clearSelection}
        onOpenBulkDelete={() => setBulkDeleteOpen(true)}
      />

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
              <Button variant="ghost" size="sm" className="h-7 w-7 p-0" title={row.status === "active" ? t("products.deactivate") : t("products.activate")} onClick={() => toggleStatus(productTarget)}>
                <Power className={`h-3.5 w-3.5 ${row.status === "active" ? "text-green-600" : "text-gray-400"}`} />
              </Button>
              <Button variant="ghost" size="sm" className="h-7 w-7 p-0" title={t("products.quick_pricing_btn")} onClick={() => setQuickPriceRow(row)}>
                <CurrencyDollar className="h-3.5 w-3.5 text-emerald-600" />
              </Button>
              <Button variant="ghost" size="sm" className="h-7 w-7 p-0" title={t("products.duplicate_action")} disabled={duplicatingId === productTarget.id} onClick={() => void duplicateProduct(productTarget)}>
                <Copy className="h-3.5 w-3.5 text-blue-600" />
              </Button>
              <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => void editor.openEdit(productTarget)}>
                <PencilSimple className="h-3.5 w-3.5 text-gray-500" />
              </Button>
              <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => { setDeleteTarget(productTarget); setDeleteOpen(true); }}>
                <Trash className="h-3.5 w-3.5 text-red-500" />
              </Button>
            </>
          );
        }}
      />

      <QuickPricingDialog t={t} row={quickPriceRow} onClose={() => setQuickPriceRow(null)} onSaved={fetchProducts} />

      <ConfirmDialog
        open={deleteOpen} onOpenChange={setDeleteOpen}
        title={t("products.delete_title")}
        message={translate(locale, "products.delete_confirm_msg", { title: deleteTarget?.title ?? "" })}
        onConfirm={confirmDelete}
        confirmLabel={deleting ? t("products.deleting") : t("common.delete")}
        variant="danger"
      />

      <ConfirmDialog
        open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen}
        title={t("products.delete_selected_title")}
        message={translate(locale, "products.delete_selected_msg", { count: selectedCount })}
        onConfirm={confirmBulkDelete}
        confirmLabel={bulkBusy ? t("products.deleting") : t("products.delete_selected_btn")}
        variant="danger"
      />

      <BulkCatalogEditDialog
        t={t} locale={locale} open={bulkCatalogOpen} selectedCount={selectedCount} categories={categories}
        buildScope={() => selectionScope(false)} onOpenChange={setBulkCatalogOpen}
        onCompleted={() => { clearSelection(); void fetchProducts(); }}
      />

      <BulkSkuEditDialog
        t={t} locale={locale} open={bulkSkuOpen} selectedCount={selectedCount} categories={categories}
        buildScope={() => selectionScope(true)} onOpenChange={setBulkSkuOpen}
        onCompleted={() => { clearSelection(); void fetchProducts(); }}
      />

      <ProductEditDialog
        t={t} locale={locale} categories={categories} productTypeOptions={productTypeOptions}
        productTypeLabel={productTypeLabel} activeSupplierList={activeSupplierList} editor={editor}
      />
    </>
  );
}
