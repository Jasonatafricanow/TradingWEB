"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { translate, type Locale } from "@/i18n";
import { apiFetch } from "@/lib/client-api";
import { API_MESSAGES } from "@/lib/api-messages";
import {
  DEFAULT_FORM,
  buildProductSaveRequest,
  extractApiErrorMessage,
  extractProductConflict,
  mapApiImagesToForm,
  mapApiVariantsToForm,
  productToFormData,
  type ProductConflictDetails,
  type ProductFormData,
  type ProductImageItem,
  type ProductVariant,
  type SectionLoadState,
} from "../product-editor-state";
import {
  DEFAULT_NEW_ADJUST,
  DEFAULT_QUOTE_DRAFT,
  buildSupplierQuoteCreatePayload,
  collectCreateStockAdjustments,
  collectEditStockAdjustments,
  computeSyncedCostsFromQuotes,
  createClientIdempotencyKey,
  createProductEditorResetState,
  normalizeProductImagesForSave,
  requestProductJson,
  type ActiveSupplierOption,
  type InventoryDraft,
  type LocationInventoryRow,
  type LocationTarget,
  type NewStockAdjustDraft,
  type Product,
  type SupplierQuoteDraft,
  type SupplierQuoteRow,
} from "../product-catalog-helpers";

type SectionKey = "basic" | "variants" | "images";
type SectionStatus = { state: SectionLoadState; error: string | null };

const DEFAULT_VARIANT_BULK = {
  price: "", compareAt: "", cost: "", stock: "", weight: "", weightUnit: "kg", skuPrefix: "",
};

const LOADED_SECTIONS: Record<SectionKey, SectionStatus> = {
  basic: { state: "loaded", error: null },
  variants: { state: "loaded", error: null },
  images: { state: "loaded", error: null },
};

const IDLE_SECTIONS: Record<SectionKey, SectionStatus> = {
  basic: { state: "idle", error: null },
  variants: { state: "idle", error: null },
  images: { state: "idle", error: null },
};

interface UseProductEditorOptions {
  t: (key: string) => string;
  locale: Locale;
  onSaved: () => void;
  onClearPendingEdit: () => void;
  onSuppliersLoaded: (suppliers: ActiveSupplierOption[]) => void;
}

export function useProductEditor(options: UseProductEditorOptions) {
  const { t, locale, onSaved, onClearPendingEdit, onSuppliersLoaded } = options;

  const [open, setOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Product | null>(null);
  const [archiveRedirectTo, setArchiveRedirectTo] = useState("");
  const [form, setForm] = useState<ProductFormData>(DEFAULT_FORM);
  const [initialForm, setInitialForm] = useState<ProductFormData | null>(null);
  const [variants, setVariants] = useState<ProductVariant[]>([]);
  const [initialVariants, setInitialVariants] = useState<ProductVariant[]>([]);
  const [productImages, setProductImages] = useState<ProductImageItem[]>([]);
  const [initialImages, setInitialImages] = useState<ProductImageItem[]>([]);
  const [hasVariants, setHasVariants] = useState(false);
  const [initialHasVariants, setInitialHasVariants] = useState(false);
  const [sections, setSections] = useState<Record<SectionKey, SectionStatus>>(IDLE_SECTIONS);
  const [conflictState, setConflictState] = useState<ProductConflictDetails | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [variantBulk, setVariantBulk] = useState(DEFAULT_VARIANT_BULK);
  const [locationInventoryRows, setLocationInventoryRows] = useState<LocationInventoryRow[]>([]);
  const [locationTargets, setLocationTargets] = useState<LocationTarget[]>([]);
  const [inventoryDrafts, setInventoryDrafts] = useState<Record<string, InventoryDraft>>({});
  const [newAdjust, setNewAdjust] = useState<NewStockAdjustDraft>({ ...DEFAULT_NEW_ADJUST });
  const [createLocationKey, setCreateLocationKey] = useState("");
  const [createSingleStock, setCreateSingleStock] = useState("");
  const [supplierQuotes, setSupplierQuotes] = useState<SupplierQuoteRow[]>([]);
  const [quoteDraft, setQuoteDraft] = useState<SupplierQuoteDraft>({ ...DEFAULT_QUOTE_DRAFT });
  const [quoteAdding, setQuoteAdding] = useState(false);
  const loadSeqRef = useRef(0);

  const resetTransientProductState = () => {
    const clean = createProductEditorResetState();
    setLocationInventoryRows(clean.locationInventoryRows);
    setInventoryDrafts(clean.inventoryDrafts);
    setNewAdjust(clean.newAdjust);
    setSupplierQuotes(clean.supplierQuotes);
    setQuoteDraft(clean.quoteDraft);
  };

  const setSection = (key: SectionKey, next: SectionStatus) =>
    setSections((prev) => ({ ...prev, [key]: next }));

  const loadSection = async <T,>(key: SectionKey, url: string, apply: (json: T) => void) => {
    setSection(key, { state: "loading", error: null });
    try {
      const json = await requestProductJson<T>(url, undefined, t("products.load_failed_generic"));
      apply(json);
      setSection(key, { state: "loaded", error: null });
    } catch (err) {
      setSection(key, {
        state: "error",
        error: err instanceof Error ? err.message : t("products.load_failed_generic"),
      });
    }
  };

  const loadBasicProduct = (productId: string) =>
    loadSection<{ data?: Product }>("basic", `/api/admin/products/${productId}`, (json) => {
      if (!json.data) throw new Error(t("products.load_failed_generic"));
      const nextForm = productToFormData(json.data as unknown as Record<string, unknown>);
      setEditTarget(json.data);
      setForm(nextForm);
      setInitialForm(nextForm);
    });

  const loadProductVariants = (productId: string) =>
    loadSection<{ data?: Array<Record<string, unknown>> }>(
      "variants",
      `/api/admin/products/${productId}/variants`,
      (json) => {
        const mapped = mapApiVariantsToForm(json.data || []);
        setVariants(mapped);
        setInitialVariants(mapped);
        setHasVariants(mapped.length > 0);
        setInitialHasVariants(mapped.length > 0);
      },
    );

  const loadProductImages = (productId: string) =>
    loadSection<{ data?: Array<Record<string, unknown>> }>(
      "images",
      `/api/admin/products/${productId}/images`,
      (json) => {
        const mapped = mapApiImagesToForm(json.data || []);
        setProductImages(mapped);
        setInitialImages(mapped);
      },
    );

  const fetchActiveLocationTargets = async () => {
    const [whRes, storeRes] = await Promise.all([
      apiFetch("/api/admin/warehouses?type=warehouse"),
      apiFetch("/api/admin/stores"),
    ]);
    const whJson = await whRes.json().catch(() => ({ data: [] }));
    const storeJson = await storeRes.json().catch(() => ({ data: [] }));
    const targets: LocationTarget[] = [];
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

  const loadProductLocationInventory = async (productId: string, expectedSeq = loadSeqRef.current) => {
    try {
      const [invRes, targets, quoteRes, supRes] = await Promise.all([
        apiFetch(`/api/admin/inventory?product_id=${encodeURIComponent(productId)}`),
        fetchActiveLocationTargets(),
        apiFetch(`/api/admin/products/${encodeURIComponent(productId)}/suppliers`),
        apiFetch("/api/admin/suppliers?active=true"),
      ]);
      if (loadSeqRef.current !== expectedSeq) return;
      const invJson = await invRes.json().catch(() => ({ data: [] }));
      const quoteJson = await quoteRes.json().catch(() => ({ data: { quotes: [] } }));
      const supJson = await supRes.json().catch(() => ({ data: [] }));
      setSupplierQuotes(quoteJson.data?.quotes || []);
      onSuppliersLoaded((supJson.data || []) as ActiveSupplierOption[]);

      const rows = (invJson.data || []) as LocationInventoryRow[];
      setLocationInventoryRows(rows);
      const drafts: Record<string, InventoryDraft> = {};
      for (const row of rows) {
        drafts[row.id] = { targetStock: String(row.stock ?? 0), note: "", idemKey: createClientIdempotencyKey() };
      }
      setInventoryDrafts(drafts);
      setNewAdjust({ ...DEFAULT_NEW_ADJUST, locationKey: targets[0]?.key || "", idemKey: createClientIdempotencyKey() });
    } catch (err) {
      if (loadSeqRef.current === expectedSeq) {
        setSupplierQuotes([]);
        setLocationInventoryRows([]);
        setInventoryDrafts({});
        setNewAdjust({ ...DEFAULT_NEW_ADJUST });
      }
      console.warn("[admin/products] failed to load location inventory metadata:", err);
    }
  };

  const handleImageUpload = async (file: File) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      toast.error(t("products.media_file_too_large"));
      return;
    }
    setUploadingImage(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("folder", "products");
      const { getStoredToken } = await import("@/contexts/auth-context");
      const token = getStoredToken() || "";
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch("/api/admin/media/upload", { method: "POST", credentials: "include", headers, body: formData });
      const json = await res.json();
      if (!res.ok || json.error) throw new Error(json.error || t("products.media_upload_failed"));
      setForm((prev) => ({ ...prev, image_key: json.url || json.path || "" }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.media_upload_failed"));
    } finally {
      setUploadingImage(false);
    }
  };

  const addProductSupplierQuote = async () => {
    if (!editTarget || !quoteDraft.supplier_id || !quoteDraft.unit_price) {
      toast.error(t("products.supplier_select"));
      return;
    }
    setQuoteAdding(true);
    try {
      await requestProductJson(
        `/api/admin/products/${encodeURIComponent(editTarget.id)}/suppliers`,
        {
          method: "POST",
          body: JSON.stringify(buildSupplierQuoteCreatePayload({ quoteDraft, hasVariants, variants })),
        },
        t("products.quote_save_failed"),
      );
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

  const syncCostFromPreferredQuotes = () => {
    const result = computeSyncedCostsFromQuotes({ supplierQuotes, hasVariants, variants });
    if (result.syncedCount === 0) {
      toast.warning(t("products.sync_cost_none"));
      return;
    }
    if (hasVariants && variants.length > 0) setVariants(result.nextVariants);
    if (result.nextProductCost !== null) setForm((prev) => ({ ...prev, cost_price: result.nextProductCost! }));
    toast.success(translate(locale, "products.sync_cost_done", { count: result.syncedCount }));
  };

  const openEdit = async (p?: Product) => {
    const seq = ++loadSeqRef.current;
    setVariantBulk(DEFAULT_VARIANT_BULK);
    setConflictState(null);
    setArchiveRedirectTo("");
    resetTransientProductState();
    setCreateSingleStock("");
    setVariants([]);
    setInitialVariants([]);
    setHasVariants(false);
    setInitialHasVariants(false);
    setProductImages([]);
    setInitialImages([]);

    if (p) {
      const rowForm = productToFormData(p as unknown as Record<string, unknown>);
      setEditTarget(p);
      setForm(rowForm);
      setInitialForm(rowForm);
      setOpen(true);
      await Promise.all([
        loadBasicProduct(p.id),
        loadProductVariants(p.id),
        loadProductImages(p.id),
        loadProductLocationInventory(p.id, seq),
      ]);
      return;
    }

    setEditTarget(null);
    setForm(DEFAULT_FORM);
    setInitialForm(DEFAULT_FORM);
    setSections(LOADED_SECTIONS);
    setOpen(true);
    fetchActiveLocationTargets()
      .then((targets) => {
        if (loadSeqRef.current === seq) {
          setCreateLocationKey((prev) => prev || targets[0]?.key || "");
        }
      })
      .catch((err) => console.warn("[admin/products] failed to load location targets:", err));
  };

  const closeEditDialog = () => {
    loadSeqRef.current += 1;
    setOpen(false);
    setSaving(false);
    setConflictState(null);
    setArchiveRedirectTo("");
    resetTransientProductState();
    onClearPendingEdit();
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
    await requestProductJson(
      `/api/admin/products/${targetId}/lifecycle`,
      { method: "POST", body: JSON.stringify({ target_status: "archived", archive_redirect_to: redirectTarget }) },
      t("products.save_failed"),
    );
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

  const validateBeforeSave = (): boolean => {
    if (!form.title.trim()) { toast.error(t("products.validation_title_required")); return false; }
    if (!form.category_id) { toast.error(t("products.validation_category_required")); return false; }
    if (!form.type) { toast.error(t("products.validation_type_required")); return false; }
    if (sections.variants.state !== "loaded") return true;
    if (!hasVariants || variants.length === 0) {
      if (!form.price.trim()) { toast.error(t("products.validation_price_required")); return false; }
      const parsedPrice = Number(form.price);
      if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
        toast.error(API_MESSAGES.supplierSkuInvalidPrice);
        return false;
      }
      return true;
    }
    const invalidVariant = variants.find((v) => {
      const num = v.price.trim() ? Number(v.price.trim()) : NaN;
      return !Number.isFinite(num) || num < 0;
    });
    if (invalidVariant) { toast.error(API_MESSAGES.supplierSkuInvalidPrice); return false; }
    return true;
  };

  const syncSavedProductAndVariants = (json: { data?: Product; variants?: Array<Record<string, unknown>> }) => {
    if (json.data) {
      const syncedForm = productToFormData(json.data as unknown as Record<string, unknown>);
      setEditTarget(json.data);
      setForm(syncedForm);
      setInitialForm(syncedForm);
    }
    if (Array.isArray(json.variants)) {
      const syncedVariants = mapApiVariantsToForm(json.variants);
      setVariants(syncedVariants);
      setInitialVariants(syncedVariants);
      setHasVariants(syncedVariants.length > 0);
      setInitialHasVariants(syncedVariants.length > 0);
    }
  };

  const saveProductImages = async (productId: string, savedBasicOrVariants: boolean) => {
    const normalizedImages = normalizeProductImagesForSave(productImages);
    const imageRes = await apiFetch(`/api/admin/products/${productId}/images`, {
      method: "PUT",
      body: JSON.stringify({ images: normalizedImages }),
    });
    const imageJson = await imageRes.json().catch(() => ({}));
    if (!imageRes.ok || imageJson.error) {
      throw new Error(
        savedBasicOrVariants
          ? t("products.images_retry_hint")
          : extractApiErrorMessage(imageJson, t("products.save_failed")),
      );
    }
    const syncedImages = mapApiImagesToForm((imageJson.data || []) as Array<Record<string, unknown>>);
    setProductImages(syncedImages);
    setInitialImages(syncedImages);
  };

  const saveProduct = async (saveOpts?: {
    forceOverwrite?: boolean;
    overrideInitialForm?: ProductFormData;
    overrideInitialVariants?: ProductVariant[];
    overrideInitialHasVariants?: boolean;
  }) => {
    if (!validateBeforeSave()) return;
    setSaving(true);
    let savedBasicOrVariantsThisAttempt = false;
    try {
      if (editTarget) {
        const stockResult = collectEditStockAdjustments({
          locationInventoryRows, inventoryDrafts, locationTargets,
          newAdjustLocationKey: newAdjust.locationKey,
          newAdjustVariantId: newAdjust.variantId,
          newAdjustTargetStock: newAdjust.targetStock,
          newAdjustNote: newAdjust.note,
          newAdjustIdemKey: newAdjust.idemKey,
          hasVariants, variantsCount: variants.length,
        });
        if (stockResult.errorKey) { toast.error(t(stockResult.errorKey)); return; }

        const plan = buildProductSaveRequest({
          initialForm: saveOpts?.overrideInitialForm ?? initialForm ?? form,
          currentForm: form,
          variantsLoadState: sections.variants.state,
          initialVariants: saveOpts?.overrideInitialVariants ?? initialVariants,
          initialHasVariants: saveOpts?.overrideInitialHasVariants ?? initialHasVariants,
          currentVariants: variants,
          currentHasVariants: hasVariants,
          imagesLoadState: sections.images.state,
          initialImages,
          currentImages: productImages,
          stockAdjustments: stockResult.adjustments,
          forceOverwrite: saveOpts?.forceOverwrite,
        });
        const hasArchiveRedirect = form.publish_status === "archived" && archiveRedirectTo.trim() !== "";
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
            if (conflict) { setConflictState(conflict); return; }
            if ((json as { error?: { code?: string } }).error?.code === "INVENTORY_CONFLICT") {
              await loadProductLocationInventory(editTarget.id);
            }
          }
          if (!res.ok || json.error) throw new Error(extractApiErrorMessage(json, t("products.save_failed")));
          savedBasicOrVariantsThisAttempt = true;
          syncSavedProductAndVariants(json);
          if (Array.isArray(json.inventory_adjustments) && json.inventory_adjustments.length > 0) {
            await loadProductLocationInventory(editTarget.id);
          }
        }
        if (plan.imagesSaveNeeded) await saveProductImages(editTarget.id, savedBasicOrVariantsThisAttempt);
        await applyArchiveRedirectIfNeeded(editTarget.id);
      } else {
        const normalizedImages = normalizeProductImagesForSave(productImages);
        const createStockResult = collectCreateStockAdjustments({
          productType: form.type, hasVariants, variants, locationTargets, createLocationKey, createSingleStock,
        });
        if (createStockResult.errorKey) { toast.error(t(createStockResult.errorKey)); return; }

        const json = await requestProductJson<{
          data?: Product;
          variants?: Array<Record<string, unknown>>;
          images?: Array<Record<string, unknown>>;
        }>(
          "/api/admin/products",
          {
            method: "POST",
            body: JSON.stringify({
              ...form,
              variants: hasVariants ? variants : [],
              ...(normalizedImages.length > 0 ? { images: normalizedImages } : {}),
              ...(createStockResult.adjustments.length > 0
                ? { initial_stock_adjustments: createStockResult.adjustments }
                : {}),
            }),
          },
          t("products.save_failed"),
        );
        if (!json.data?.id) throw new Error(t("products.save_failed"));
        const productId = String(json.data.id);
        syncSavedProductAndVariants(json);
        if (!Array.isArray(json.variants)) {
          setInitialVariants(variants);
          setInitialHasVariants(hasVariants && variants.length > 0);
        }
        setSections(LOADED_SECTIONS);
        savedBasicOrVariantsThisAttempt = true;

        if (Array.isArray(json.images)) {
          const syncedImages = mapApiImagesToForm(json.images);
          setProductImages(syncedImages);
          setInitialImages(syncedImages);
        } else if (normalizedImages.length > 0) {
          await saveProductImages(productId, true);
        } else {
          setInitialImages([]);
        }
        await applyArchiveRedirectIfNeeded(productId);
      }

      toast.success(editTarget ? t("products.updated_ok") : t("products.created_ok"));
      closeEditDialog();
      onSaved();
    } catch (err) {
      console.error("[saveProduct] save failed:", err);
      toast.error(err instanceof Error ? err.message : t("products.save_failed"));
      if (savedBasicOrVariantsThisAttempt) onSaved();
    } finally {
      setSaving(false);
    }
  };

  const confirmOverwriteConflicts = async (details: ProductConflictDetails) => {
    const nextInitialForm = details.latestProduct ? productToFormData(details.latestProduct) : initialForm ?? form;
    const nextInitialVariants = details.latestVariants ? mapApiVariantsToForm(details.latestVariants) : initialVariants;
    const nextInitialHasVariants = details.latestVariants ? nextInitialVariants.length > 0 : initialHasVariants;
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

  return {
    open, saving, editTarget, form, setForm, archiveRedirectTo, setArchiveRedirectTo,
    sections, conflictState, setConflictState, hasVariants, variants, productImages,
    uploadingImage, variantBulk, locationTargets, createLocationKey, setCreateLocationKey,
    createSingleStock, setCreateSingleStock, locationInventoryRows, inventoryDrafts,
    newAdjust, supplierQuotes, quoteDraft, quoteAdding, openEdit, closeEditDialog, saveProduct,
    applyServerConflictValues, confirmOverwriteConflicts, addProductSupplierQuote,
    setPreferredProductQuote, syncCostFromPreferredQuotes, handleImageUpload,
    onOpenChange: (nextOpen: boolean) => {
      if (saving) return;
      if (nextOpen) setOpen(true);
      else closeEditDialog();
    },
    retrySection: (key: SectionKey) => {
      if (!editTarget) return;
      if (key === "basic") void loadBasicProduct(editTarget.id);
      else if (key === "variants") void loadProductVariants(editTarget.id);
      else void loadProductImages(editTarget.id);
    },
    patchVariantBulk: (patch: Partial<typeof DEFAULT_VARIANT_BULK>) =>
      setVariantBulk((prev) => ({ ...prev, ...patch })),
    resetVariantBulk: () => setVariantBulk(DEFAULT_VARIANT_BULK),
    patchNewAdjust: (patch: Partial<typeof DEFAULT_NEW_ADJUST>) =>
      setNewAdjust((prev) => ({ ...prev, ...patch })),
    updateInventoryDraft: (rowId: string, draft: InventoryDraft) =>
      setInventoryDrafts((prev) => ({ ...prev, [rowId]: draft })),
    updateQuoteDraft: (patch: Partial<SupplierQuoteDraft>) =>
      setQuoteDraft((prev) => ({ ...prev, ...patch })),
    toggleHasVariants: (checked: boolean) => {
      setHasVariants(checked);
      if (!checked) setVariants([]);
    },
    addVariant: (v: ProductVariant) => setVariants((prev) => [...prev, v]),
    removeVariant: (index: number) => setVariants((prev) => prev.filter((_, idx) => idx !== index)),
    updateVariant: (index: number, patch: Partial<ProductVariant>) =>
      setVariants((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item))),
    markDefaultVariant: (index: number) =>
      setVariants((prev) => prev.map((item, i) => ({ ...item, is_default: i === index }))),
    applyVariantBulkValue: (field: keyof ProductVariant, value: string) =>
      setVariants((prev) => prev.map((variant) => ({ ...variant, [field]: value }))),
    generateVariantSkus: () => {
      const prefix = variantBulk.skuPrefix.trim();
      if (!prefix) { toast.error(t("products.variants_sku_prefix_required")); return; }
      setVariants((prev) => prev.map((v, i) => ({ ...v, sku: `${prefix}-${String(i + 1).padStart(3, "0")}` })));
    },
    addImage: (item: ProductImageItem) => setProductImages((prev) => [...prev, item]),
    updateImage: (index: number, patch: Partial<ProductImageItem>) =>
      setProductImages((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item))),
    removeImage: (index: number) => setProductImages((prev) => prev.filter((_, idx) => idx !== index)),
  };
}

export type ProductEditorController = ReturnType<typeof useProductEditor>;
