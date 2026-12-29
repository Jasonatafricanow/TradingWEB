import { afterEach, describe, expect, it, vi } from "vitest";
import { translate } from "@/i18n";
import {
  DEFAULT_FORM,
  buildProductSaveRequest,
  buildVariantDiff,
  extractApiErrorMessage,
  extractProductConflict,
  mapApiImagesToForm,
  mapApiVariantsToForm,
  mapCatalogViewForQuery,
  parseAdminProductsUrlParams,
  productToFormData,
  type ProductImageItem,
  type ProductVariant,
} from "@/app/admin/products/product-editor-state";
import {
  DEFAULT_NEW_ADJUST,
  DEFAULT_QUOTE_DRAFT,
  KEEP_CATEGORY_VALUE,
  buildBulkCatalogPayload,
  buildBulkSkuRulesPayload,
  buildSelectionScopePayload,
  buildSupplierQuoteCreatePayload,
  collectCreateStockAdjustments,
  collectEditStockAdjustments,
  computeSyncedCostsFromQuotes,
  createProductEditorResetState,
  formReadinessIssueKeys,
  formatRangeValue,
  normalizeProductImagesForSave,
  productReadinessIssueKeys,
  type LocationInventoryRow,
  type LocationTarget,
  type Product,
  type SupplierQuoteRow,
} from "@/app/admin/products/product-catalog-helpers";

function sampleVariant(overrides: Partial<ProductVariant> = {}): ProductVariant {
  return {
    id: "var-1",
    title: "Black / M",
    sku: "BLK-M",
    barcode: "100001",
    price: "25.00",
    compare_at_price: "30.00",
    cost: "12.00",
    stock: "8",
    weight: "0.40",
    weight_unit: "kg",
    option1: "Black",
    option2: "M",
    option3: "",
    is_default: true,
    image: "/uploads/blk-m.png",
    ...overrides,
  };
}

function sampleImage(overrides: Partial<ProductImageItem> = {}): ProductImageItem {
  return {
    id: "img-1",
    src: "/uploads/p1.png",
    original_url: "/uploads/p1.png",
    alt: "Front",
    variant_id: "",
    position: 1,
    mirror_status: "mirrored",
    ...overrides,
  };
}

describe("Admin Products editor state black-box contracts", () => {
  it("normalizes raw API product rows into editable form state including publish_status fallback", () => {
    const inactive = productToFormData({
      title: "Drill",
      price: 49.5,
      compare_at_price: null,
      cost_price: "20.00",
      category_id: "cat-1",
      type: "physical",
      status: "inactive",
      scheduled_publish_at: "2026-12-30T14:30:00.000Z",
    });

    expect(inactive.title).toBe("Drill");
    expect(inactive.price).toBe("49.5");
    expect(inactive.compare_at_price).toBe("");
    expect(inactive.cost_price).toBe("20.00");
    expect(inactive.publish_status).toBe("draft");
    expect(inactive.scheduled_publish_at).toBe("2026-12-30T14:30");

    const explicit = productToFormData({
      title: "Scheduled Drill",
      status: "inactive",
      publish_status: "scheduled",
    });
    expect(explicit.publish_status).toBe("scheduled");
    expect(explicit.type).toBe("service");
    expect(explicit.delivery_method).toBe("online");
  });

  it("maps API variants and gallery images with deterministic defaults", () => {
    const variants = mapApiVariantsToForm([
      { id: "v-1", title: "Std", price: 12, stock: 4, is_default: 1 },
      { title: "New", price: null, weight_unit: "", is_default: 0 },
    ]);
    expect(variants).toEqual([
      {
        id: "v-1",
        title: "Std",
        sku: "",
        barcode: "",
        price: "12",
        compare_at_price: "",
        cost: "",
        stock: "4",
        weight: "",
        weight_unit: "kg",
        option1: "",
        option2: "",
        option3: "",
        is_default: true,
        image: "",
      },
      {
        id: undefined,
        title: "New",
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
      },
    ]);

    const images = mapApiImagesToForm([
      { src: "/uploads/a.png" },
      { id: "i-2", src: "/uploads/b.png", original_url: "https://cdn.example/b.png", alt: "B", variant_id: "v-1", position: 5, mirror_status: "mirrored" },
    ]);
    expect(images).toEqual([
      { id: undefined, src: "/uploads/a.png", original_url: "/uploads/a.png", alt: "", variant_id: "", position: 1, mirror_status: "skipped" },
      { id: "i-2", src: "/uploads/b.png", original_url: "https://cdn.example/b.png", alt: "B", variant_id: "v-1", position: 5, mirror_status: "mirrored" },
    ]);
  });

  it("treats numerically equivalent decimals as unchanged and omits price when loaded variants drive pricing", () => {
    const initialForm = { ...DEFAULT_FORM, title: "Drill", price: "25.00", cost_price: "12.00", category_id: "cat-1" };
    const equivalentForm = { ...initialForm, price: "25", cost_price: "12.0" };
    const v1 = sampleVariant();

    const noOpPlan = buildProductSaveRequest({
      initialForm,
      currentForm: equivalentForm,
      variantsLoadState: "loaded",
      initialVariants: [v1],
      initialHasVariants: true,
      currentVariants: [{ ...v1, price: "25" }],
      currentHasVariants: true,
      imagesLoadState: "loaded",
      initialImages: [sampleImage()],
      currentImages: [sampleImage()],
    });

    expect(noOpPlan.hasProductOrVariantSave).toBe(false);
    expect(noOpPlan.imagesSaveNeeded).toBe(false);
    expect(noOpPlan.productBody).toEqual({});

    const editedWithVariants = buildProductSaveRequest({
      initialForm,
      currentForm: { ...initialForm, title: "Drill Pro", price: "99.00" },
      variantsLoadState: "loaded",
      initialVariants: [v1],
      initialHasVariants: true,
      currentVariants: [v1],
      currentHasVariants: true,
      imagesLoadState: "loaded",
      initialImages: [],
      currentImages: [],
    });

    expect(editedWithVariants.hasProductOrVariantSave).toBe(true);
    expect(editedWithVariants.productBody).toEqual({
      title: "Drill Pro",
      expected_fields: { title: "Drill" },
    });
  });

  it("includes full expected_variants snapshot on variant mutation and supports stock adjustments + forceOverwrite", () => {
    const v1 = sampleVariant({ id: "var-1", title: "S", price: "10.00" });
    const v2 = sampleVariant({ id: "var-2", title: "L", price: "15.00", is_default: false });

    const diff = buildVariantDiff([v1, v2], true, [{ ...v1, price: "11.00" }], true);
    expect(diff.changed).toBe(true);
    expect(diff.payload).toHaveLength(1);
    expect(diff.expectedVariants).toEqual([
      {
        id: "var-1",
        title: "S",
        sku: "BLK-M",
        barcode: "100001",
        price: "10.00",
        compare_at_price: "30.00",
        cost: "12.00",
        weight: "0.40",
        weight_unit: "kg",
        option1: "Black",
        option2: "M",
        option3: "",
        is_default: true,
        image: "/uploads/blk-m.png",
      },
      { id: "var-2", title: "L", price: "15.00" },
    ]);

    const stockOnlyPlan = buildProductSaveRequest({
      initialForm: DEFAULT_FORM,
      currentForm: DEFAULT_FORM,
      variantsLoadState: "loading",
      initialVariants: [],
      initialHasVariants: false,
      currentVariants: [],
      currentHasVariants: false,
      imagesLoadState: "idle",
      initialImages: [],
      currentImages: [sampleImage()],
      stockAdjustments: [
        { variant_id: "var-1", warehouse_id: "wh-1", store_id: null, target_stock: 20, expected_stock: 8, note: "recount", idempotency_key: "idem-1" },
      ],
      forceOverwrite: true,
    });

    expect(stockOnlyPlan.hasProductOrVariantSave).toBe(true);
    expect(stockOnlyPlan.imagesSaveNeeded).toBe(false);
    expect(stockOnlyPlan.productBody).toEqual({
      stock_adjustments: [
        { variant_id: "var-1", warehouse_id: "wh-1", store_id: null, target_stock: 20, expected_stock: 8, note: "recount", idempotency_key: "idem-1" },
      ],
      force_overwrite: true,
    });
  });

  it("maps catalog query views, parses URL params, and extracts API errors/conflicts", () => {
    expect(mapCatalogViewForQuery("sku", "out_of_stock")).toBe("variant_out_of_stock");
    expect(mapCatalogViewForQuery("product", "out_of_stock")).toBe("out_of_stock");
    expect(mapCatalogViewForQuery("sku", "needs_pt")).toBe("needs_pt");

    expect(
      parseAdminProductsUrlParams("view=needs_seo&search=%20drill%20&granularity=sku&type=physical&status=active&category_id=c1&supplier_id=s1&edit=p9"),
    ).toEqual({
      view: "needs_seo",
      search: "drill",
      granularity: "sku",
      type: "physical",
      status: "active",
      category_id: "c1",
      supplier_id: "s1",
      edit: "p9",
    });

    expect(parseAdminProductsUrlParams("granularity=bogus&search=%20%20")).toEqual({
      view: undefined,
      search: undefined,
      granularity: undefined,
      type: undefined,
      status: undefined,
      edit: undefined,
    });

    expect(extractApiErrorMessage({ error: "Direct error" }, "Fallback")).toBe("Direct error");
    expect(extractApiErrorMessage({ error: { message: "Nested message" } }, "Fallback")).toBe("Nested message");
    expect(extractApiErrorMessage({ error: { message: "   " } }, "Fallback")).toBe("Fallback");
    expect(extractApiErrorMessage(null, "Fallback")).toBe("Fallback");

    expect(extractProductConflict({ error: { code: "OTHER", details: { conflicts: [{}] } } })).toBeNull();
    expect(extractProductConflict({ error: { code: "PRODUCT_CONFLICT", details: { conflicts: [] } } })).toBeNull();
  });
});

describe("Admin Products HTTP API boundary contracts", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock("@/services/auth/auth-middleware");
    vi.doUnmock("@/services/admin/products-service");
    vi.doUnmock("@/services/admin/product-bulk-service");
    vi.doUnmock("@/services/admin/audit-service");
    vi.doUnmock("@/lib/db");
    vi.doUnmock("@/config/constants");
  });

  it("GET /api/admin/products forwards filters and granularity and PATCH handles bulk actions & validation", async () => {
    vi.resetModules();
    const listAdminProducts = vi.fn().mockResolvedValue({
      data: [{ id: "p-1", title: "Drill" }],
      total: 1,
      viewCounts: { all: 1 },
    });
    const bulkUpdateProductsStatus = vi.fn().mockResolvedValue({ updated: 2 });
    const bulkUpdateProductsCatalog = vi.fn().mockResolvedValue({ updated: 2 });
    const bulkDeleteProducts = vi.fn().mockResolvedValue({ deleted: 2 });
    const resolveTargetProductIds = vi.fn().mockResolvedValue(["p-1", "p-2"]);
    const previewBulkSkuEdit = vi.fn().mockResolvedValue({ total_skus: 2, changed_skus: 2, affected_product_count: 1, warnings: [], preview_rows: [] });
    const applyBulkSkuEdit = vi.fn().mockResolvedValue({ updated_skus: 2, updated_products: 1 });

    vi.doMock("@/services/auth/auth-middleware", async () => {
      const { errorResponse } = await vi.importActual<typeof import("@/services/auth/auth-middleware")>(
        "@/services/auth/auth-middleware",
      );
      return {
        requireStaffRole: vi.fn().mockResolvedValue(undefined),
        requireUser: vi.fn().mockResolvedValue({ id: "u-1", staffId: "s-1" }),
        errorResponse,
      };
    });
    vi.doMock("@/services/admin/products-service", () => ({
      listAdminProducts,
      bulkUpdateProductsStatus,
      bulkUpdateProductsCatalog,
      bulkDeleteProducts,
    }));
    vi.doMock("@/services/admin/product-bulk-service", () => ({
      resolveTargetProductIds,
      previewBulkSkuEdit,
      applyBulkSkuEdit,
    }));
    vi.doMock("@/services/admin/audit-service", () => ({
      logAction: vi.fn().mockResolvedValue(undefined),
      logActionSafely: vi.fn().mockResolvedValue(undefined),
    }));
    vi.doMock("@/lib/db", () => ({
      db: {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [{ id: "cat-1" }],
            }),
          }),
        }),
      },
    }));

    const { GET, PATCH } = await import("@/app/api/admin/products/route");

    const listRes = await GET(
      new Request("http://localhost/api/admin/products?search=drill&view=variant_out_of_stock&granularity=sku&category_id=cat-1&supplier_id=sup-1&page=2&pageSize=20"),
    );
    expect(listRes.status).toBe(200);
    expect(listAdminProducts).toHaveBeenCalledWith({
      search: "drill",
      type: undefined,
      status: undefined,
      view: "variant_out_of_stock",
      categoryId: "cat-1",
      supplierId: "sup-1",
      granularity: "sku",
      page: 2,
      pageSize: 20,
    });

    const invalidStatusRes = await PATCH(
      new Request("http://localhost/api/admin/products", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "set_status", status: "bogus", ids: ["p-1"] }),
      }),
    );
    expect(invalidStatusRes.status).toBe(400);

    const statusRes = await PATCH(
      new Request("http://localhost/api/admin/products", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "set_status", status: "inactive", selection_mode: "explicit", ids: ["p-1", "p-2"] }),
      }),
    );
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({ success: true, data: { updated: 2 } });

    const emptyCatalogRes = await PATCH(
      new Request("http://localhost/api/admin/products", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "update_catalog", fields: {}, ids: ["p-1"] }),
      }),
    );
    expect(emptyCatalogRes.status).toBe(400);

    const catalogRes = await PATCH(
      new Request("http://localhost/api/admin/products", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "update_catalog",
          fields: { category_id: "cat-1", vendor: "Acme" },
          tags: { mode: "add", values: ["promo", "b2b"] },
          ids: ["p-1", "p-2"],
        }),
      }),
    );
    expect(catalogRes.status).toBe(200);
    expect(bulkUpdateProductsCatalog).toHaveBeenCalledWith(["p-1", "p-2"], {
      category_id: "cat-1",
      vendor: "Acme",
      tags: { mode: "add", values: ["promo", "b2b"] },
    });

    const previewRes = await PATCH(
      new Request("http://localhost/api/admin/products", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "preview_sku_edit",
          granularity: "sku",
          ids: ["v-1"],
          rules: { price_rule: { mode: "increase_percent", value: 10 } },
        }),
      }),
    );
    expect(previewRes.status).toBe(200);
    expect(previewBulkSkuEdit).toHaveBeenCalledTimes(1);

    const deleteRes = await PATCH(
      new Request("http://localhost/api/admin/products", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "delete", ids: ["p-1", "p-2"] }),
      }),
    );
    expect(deleteRes.status).toBe(200);
    expect(bulkDeleteProducts).toHaveBeenCalledWith(["p-1", "p-2"]);

    const unknownActionRes = await PATCH(
      new Request("http://localhost/api/admin/products", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "noop", ids: ["p-1"] }),
      }),
    );
    expect(unknownActionRes.status).toBe(400);
  });

  it("PATCH /api/admin/products/[id]/pricing validates money and updates product or variant pricing", async () => {
    vi.resetModules();
    const updatedSets: Array<Record<string, unknown>> = [];
    let selectQueue: unknown[][] = [];

    vi.doMock("@/config/constants", () => ({ IS_DEMO_MODE: false }));
    vi.doMock("@/services/auth/auth-middleware", async () => {
      const { errorResponse } = await vi.importActual<typeof import("@/services/auth/auth-middleware")>(
        "@/services/auth/auth-middleware",
      );
      return {
        requireStaffRole: vi.fn().mockResolvedValue(undefined),
        requireUser: vi.fn().mockResolvedValue({ id: "u-1", staffId: "s-1" }),
        errorResponse,
      };
    });
    vi.doMock("@/services/admin/audit-service", () => ({
      logActionSafely: vi.fn().mockResolvedValue(undefined),
    }));
    vi.doMock("@/lib/db", () => ({
      db: {
        transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
          const tx = {
            select: () => ({
              from: () => ({
                where: () => {
                  const next = selectQueue.shift() ?? [];
                  const result = Promise.resolve(next);
                  return Object.assign(result, { limit: async () => next });
                },
              }),
            }),
            update: () => ({
              set: (vals: Record<string, unknown>) => {
                updatedSets.push(vals);
                return { where: async () => undefined };
              },
            }),
          };
          return fn(tx);
        },
      },
    }));

    const { PATCH } = await import("@/app/api/admin/products/[id]/pricing/route");

    const badRes = await PATCH(
      new Request("http://localhost/api/admin/products/p-1/pricing", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ price: "-1" }),
      }),
      { params: Promise.resolve({ id: "p-1" }) },
    );
    expect(badRes.status).toBe(400);

    selectQueue = [[]];
    const notFoundRes = await PATCH(
      new Request("http://localhost/api/admin/products/missing/pricing", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ price: "19.9" }),
      }),
      { params: Promise.resolve({ id: "missing" }) },
    );
    expect(notFoundRes.status).toBe(404);

    selectQueue = [
      [{ id: "p-1", price: "25.00", cost_price: "10.00" }],
      [{ id: "v-1", price: "25.00", cost: "10.00" }],
      [{ minPrice: "18.50" }],
    ];
    const variantRes = await PATCH(
      new Request("http://localhost/api/admin/products/p-1/pricing", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ variant_id: "v-1", price: "18.5", compare_at_price: "22", cost: "9.25" }),
      }),
      { params: Promise.resolve({ id: "p-1" }) },
    );
    expect(variantRes.status).toBe(200);
    expect(await variantRes.json()).toEqual({
      data: { id: "p-1", variant_id: "v-1", price: "18.50", compare_at_price: "22.00", cost: "9.25" },
    });
    expect(updatedSets).toHaveLength(2);
    expect(updatedSets[0]).toMatchObject({ price: "18.50", compare_at_price: "22.00", cost: "9.25" });
    expect(updatedSets[1]).toMatchObject({ price: "18.50" });
  });

  it("POST /api/admin/products/[id]/duplicate clones product as inactive draft with cleared barcodes and remapped image variants", async () => {
    vi.resetModules();
    const inserted: unknown[] = [];

    vi.doMock("@/config/constants", () => ({ IS_DEMO_MODE: false }));
    vi.doMock("@/services/auth/auth-middleware", async () => {
      const { errorResponse } = await vi.importActual<typeof import("@/services/auth/auth-middleware")>(
        "@/services/auth/auth-middleware",
      );
      return {
        requireStaffRole: vi.fn().mockResolvedValue(undefined),
        requireUser: vi.fn().mockResolvedValue({ id: "u-1", staffId: "s-1" }),
        errorResponse,
      };
    });
    vi.doMock("@/services/admin/audit-service", () => ({
      logAction: vi.fn().mockResolvedValue(undefined),
    }));

    const selectQueue: unknown[][] = [
      [{
        id: "p-src",
        title: "Solar Inverter",
        title_en: "Solar Inverter",
        title_ja: null,
        title_es: null,
        title_pt: "Inversor Solar",
        description: "Desc",
        description_en: null,
        description_ja: null,
        description_es: null,
        description_pt: null,
        slug: "solar-inverter",
        price: "120.00",
        compare_at_price: null,
        cost_price: "60.00",
        category_id: "cat-1",
        type: "physical",
        image_key: "/uploads/inv.png",
        seller_id: "s-1",
        barcode: "999888",
        vendor: "SunCo",
        collection: "Energy",
        tags: "solar",
        duration: null,
        delivery_method: "shipping",
        attribute_unit: null,
        meta_title: null,
        meta_title_pt: null,
        meta_description: null,
        meta_description_pt: null,
      }],
      [{
        id: "v-src-1",
        product_id: "p-src",
        title: "2kW",
        sku: "INV-2KW",
        barcode: "777666",
        price: "120.00",
        compare_at_price: null,
        cost: "60.00",
        weight: "5.00",
        weight_unit: "kg",
        option1: "2kW",
        option2: null,
        option3: null,
        position: 1,
        is_default: true,
        image: null,
      }],
      [{
        id: "img-src-1",
        product_id: "p-src",
        variant_id: "v-src-1",
        src: "/uploads/inv.png",
        original_url: "/uploads/inv.png",
        mirror_status: "mirrored",
        mirrored_at: null,
        alt: "Front",
        position: 1,
        width: 800,
        height: 600,
      }],
      [{ id: "cloned-row", title: "Solar Inverter (CLONE)", status: "inactive", publish_status: "draft" }],
    ];

    vi.doMock("@/lib/db", () => ({
      db: {
        transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
          const tx = {
            select: () => ({
              from: () => ({
                where: () => {
                  const next = selectQueue.shift() ?? [];
                  const promise = Promise.resolve(next);
                  return Object.assign(promise, { limit: async () => next });
                },
              }),
            }),
            insert: () => ({
              values: async (v: unknown) => {
                inserted.push(v);
              },
            }),
          };
          return fn(tx);
        },
      },
    }));

    const { POST } = await import("@/app/api/admin/products/[id]/duplicate/route");
    const res = await POST(
      new Request("http://localhost/api/admin/products/p-src/duplicate", { method: "POST" }),
      { params: Promise.resolve({ id: "p-src" }) },
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.variant_count).toBe(1);
    expect(body.image_count).toBe(1);

    const clonedProduct = inserted[0] as Record<string, unknown>;
    const clonedVariants = inserted[1] as Array<Record<string, unknown>>;
    const clonedImages = inserted[2] as Array<Record<string, unknown>>;
    expect(clonedProduct.status).toBe("inactive");
    expect(clonedProduct.publish_status).toBe("draft");
    expect(clonedProduct.barcode).toBeNull();
    expect(clonedVariants[0].barcode).toBeNull();
    expect(clonedVariants[0].stock).toBe(0);
    expect(clonedImages[0].variant_id).toBe(clonedVariants[0].id);
  });

  it("GET/POST/DELETE /api/admin/products/views manages saved views and returns 404 when deleting missing view", async () => {
    vi.resetModules();
    const listSavedViews = vi.fn().mockResolvedValue([{ id: "sv-1", name: "OOS SKUs", filters: { granularity: "sku", view: "variant_out_of_stock" } }]);
    const createSavedView = vi.fn().mockResolvedValue({ id: "sv-2", name: "Missing PT", filters: { view: "needs_pt" } });
    const deleteSavedView = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    vi.doMock("@/config/constants", () => ({ IS_DEMO_MODE: false }));
    vi.doMock("@/services/auth/auth-middleware", async () => {
      const { errorResponse } = await vi.importActual<typeof import("@/services/auth/auth-middleware")>(
        "@/services/auth/auth-middleware",
      );
      return {
        requireStaffRole: vi.fn().mockResolvedValue(undefined),
        requireUser: vi.fn().mockResolvedValue({ id: "u-1", staffId: "s-1" }),
        errorResponse,
      };
    });
    vi.doMock("@/services/admin/product-bulk-service", () => ({
      listSavedViews,
      createSavedView,
      deleteSavedView,
    }));

    const { GET, POST, DELETE } = await import("@/app/api/admin/products/views/route");
    const listRes = await GET(new Request("http://localhost/api/admin/products/views?scope=products") as never);
    expect(listRes.status).toBe(200);
    expect(await listRes.json()).toEqual({
      data: [{ id: "sv-1", name: "OOS SKUs", filters: { granularity: "sku", view: "variant_out_of_stock" } }],
    });

    const createRes = await POST(
      new Request("http://localhost/api/admin/products/views", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "products", name: "Missing PT", filters: { view: "needs_pt" } }),
      }) as never,
    );
    expect(createRes.status).toBe(201);
    expect(createSavedView).toHaveBeenCalledWith({
      scope: "products",
      name: "Missing PT",
      filters: { view: "needs_pt" },
      userId: "u-1",
    });

    const delOk = await DELETE(new Request("http://localhost/api/admin/products/views?id=sv-1&scope=products", { method: "DELETE" }) as never);
    expect(delOk.status).toBe(200);
    const delMissing = await DELETE(new Request("http://localhost/api/admin/products/views?id=missing&scope=products", { method: "DELETE" }) as never);
    expect(delMissing.status).toBe(404);
  });
});

describe("admin products catalog pure helper contracts", () => {
  it("computes product and form readiness issue keys, range formatting, and image normalization", () => {
    const incompleteProduct = {
      id: "p-1",
      title: "Cable",
      title_en: "Cable",
      title_pt: "",
      description: "",
      description_en: "",
      description_pt: "",
      price: "10.00",
      cost_price: "",
      category_id: "c-1",
      type: "physical",
      status: "active",
      duration: null,
      delivery_method: null,
      categories: null,
    } satisfies Product;

    expect(productReadinessIssueKeys(incompleteProduct)).toEqual([
      "products.readiness_issue_media",
      "products.readiness_issue_seo",
      "products.readiness_issue_pt",
      "products.readiness_issue_cost",
    ]);

    const completeViaVariantCost: Product = {
      ...incompleteProduct,
      image_key: "/uploads/cable.png",
      meta_title: "Cable SEO",
      meta_description: "Cable meta",
      title_pt: "Cabo",
      description_pt: "Cabo solar",
      effective_cost_min: 5.5,
      missing_cost_variant_count: 0,
    };
    expect(productReadinessIssueKeys(completeViaVariantCost)).toEqual([]);

    expect(
      formReadinessIssueKeys(
        {
          ...DEFAULT_FORM,
          title_pt: "Cabo",
          description_pt: "Desc PT",
          meta_title: "SEO",
          meta_description: "Meta",
          cost_price: "",
          image_key: "",
        },
        true,
        [sampleVariant({ cost: "4.00" })],
        [sampleImage()],
      ),
    ).toEqual([]);

    expect(formatRangeValue(null, 10, (v) => `${v}%`)).toBe("—");
    expect(formatRangeValue(12.001, 12.004, (v) => `${v.toFixed(0)}%`)).toBe("12%");
    expect(formatRangeValue(10, 25, (v) => `${v.toFixed(0)}%`)).toBe("10%–25%");

    expect(
      normalizeProductImagesForSave([
        sampleImage({ src: "   ", position: 1 }),
        sampleImage({ src: "/uploads/a.png", original_url: "", position: 9 }),
        sampleImage({ src: "/uploads/b.png", original_url: "https://cdn.example/b.png", position: 99 }),
      ]),
    ).toEqual([
      sampleImage({ src: "/uploads/a.png", original_url: "/uploads/a.png", position: 1 }),
      sampleImage({ src: "/uploads/b.png", original_url: "https://cdn.example/b.png", position: 2 }),
    ]);
  });

  it("builds selection scopes, bulk SKU rules, and bulk catalog payloads cleanly", () => {
    const skuToProductScope = buildSelectionScopePayload({
      forSkuAction: false,
      selectAllMatching: false,
      granularity: "sku",
      excludedMatchingIds: new Set(),
      selectedIds: new Set(["p1:v1", "p1:v2", "p2:v3"]),
      selectedProductByRow: new Map([
        ["p1:v1", "p1"],
        ["p1:v2", "p1"],
        ["p2:v3", "p2"],
      ]),
      search: "",
      typeFilter: "all",
      statusFilter: "all",
      productView: "all",
      categoryFilter: "all",
      supplierFilter: "all",
    });
    expect(skuToProductScope).toEqual({
      selection_mode: "explicit",
      granularity: "product",
      ids: ["p1", "p2"],
    });

    const matchingScope = buildSelectionScopePayload({
      forSkuAction: true,
      selectAllMatching: true,
      granularity: "sku",
      excludedMatchingIds: new Set(["p9:v1"]),
      selectedIds: new Set(),
      selectedProductByRow: new Map(),
      search: " inverter ",
      typeFilter: "physical",
      statusFilter: "active",
      productView: "out_of_stock",
      categoryFilter: "cat-solar",
      supplierFilter: "sup-1",
    });
    expect(matchingScope).toEqual({
      selection_mode: "matching",
      granularity: "sku",
      excluded_ids: ["p9:v1"],
      filters: {
        search: "inverter",
        type: "physical",
        status: "active",
        view: "variant_out_of_stock",
        category_id: "cat-solar",
        supplier_id: "sup-1",
        granularity: "sku",
      },
    });

    expect(
      buildBulkSkuRulesPayload({
        priceMode: "increase_percent",
        priceValue: "10",
        costMode: "none",
        costValue: "",
        categoryId: KEEP_CATEGORY_VALUE,
        tagMode: "add",
        tagsText: "featured, b2b，promo\n",
      }),
    ).toEqual({
      price_rule: { mode: "increase_percent", value: 10 },
      tags: { mode: "add", values: ["featured", "b2b", "promo"] },
    });

    expect(
      buildBulkCatalogPayload({
        categoryId: "cat-2",
        vendorEnabled: true,
        vendor: "SunCo",
        collectionEnabled: false,
        collection: "Ignored",
        tagMode: "replace",
        tagsText: "q1, q2",
      }),
    ).toEqual({
      fields: { category_id: "cat-2", vendor: "SunCo" },
      tags: { mode: "replace", values: ["q1", "q2"] },
    });
  });

  it("validates and collects edit/create stock adjustments and preferred supplier quote cost sync", () => {
    const locations: LocationTarget[] = [
      { key: "wh:wh-1", label: "Main WH", warehouse_id: "wh-1", store_id: null },
      { key: "store:st-1", label: "Maputo Store", warehouse_id: null, store_id: "st-1" },
    ];
    const rows: LocationInventoryRow[] = [
      { id: "inv-1", product_id: "p-1", variant_id: "var-1", warehouse_id: "wh-1", store_id: null, stock: 5 },
      { id: "inv-unattr", product_id: "p-1", variant_id: null, warehouse_id: null, store_id: null, stock: 2 },
    ];

    const editOk = collectEditStockAdjustments({
      locationInventoryRows: rows,
      inventoryDrafts: {
        "inv-1": { targetStock: "12", note: "recount", idemKey: "idem-1" },
        "inv-unattr": { targetStock: "9", note: "ignored", idemKey: "idem-x" },
      },
      locationTargets: locations,
      newAdjustLocationKey: "store:st-1",
      newAdjustVariantId: "var-1",
      newAdjustTargetStock: "4",
      newAdjustNote: "opening stock",
      newAdjustIdemKey: "idem-2",
      hasVariants: true,
      variantsCount: 1,
    });
    expect(editOk.errorKey).toBeUndefined();
    expect(editOk.adjustments).toEqual([
      {
        variant_id: "var-1",
        warehouse_id: "wh-1",
        store_id: null,
        target_stock: 12,
        expected_stock: 5,
        note: "recount",
        idempotency_key: "idem-1",
      },
      {
        variant_id: "var-1",
        warehouse_id: null,
        store_id: "st-1",
        target_stock: 4,
        expected_stock: 0,
        note: "opening stock",
        idempotency_key: "idem-2",
      },
    ]);

    const editMissingVariant = collectEditStockAdjustments({
      locationInventoryRows: [],
      inventoryDrafts: {},
      locationTargets: locations,
      newAdjustLocationKey: "wh:wh-1",
      newAdjustVariantId: "__default__",
      newAdjustTargetStock: "3",
      newAdjustNote: "",
      newAdjustIdemKey: "idem-3",
      hasVariants: true,
      variantsCount: 1,
    });
    expect(editMissingVariant.errorKey).toBe("inventory.variant_required_hint");

    const createMissingLoc = collectCreateStockAdjustments({
      productType: "physical",
      hasVariants: false,
      variants: [],
      locationTargets: [],
      createLocationKey: "",
      createSingleStock: "7",
    });
    expect(createMissingLoc.errorKey).toBe("inventory.location_required_hint");

    const createVariantOk = collectCreateStockAdjustments({
      productType: "physical",
      hasVariants: true,
      variants: [sampleVariant({ stock: "0" }), sampleVariant({ id: "var-2", stock: "6" })],
      locationTargets: locations,
      createLocationKey: "wh:wh-1",
      createSingleStock: "",
    });
    expect(createVariantOk.errorKey).toBeUndefined();
    expect(createVariantOk.adjustments).toHaveLength(1);
    expect(createVariantOk.adjustments[0].variant_index).toBe(1);
    expect(createVariantOk.adjustments[0].warehouse_id).toBe("wh-1");
    expect(createVariantOk.adjustments[0].target_stock).toBe(6);

    const quotes: SupplierQuoteRow[] = [
      {
        id: "q-1",
        supplier_id: "s-1",
        supplier_name: "Alpha",
        supplier_code: "ALP",
        variant_id: "var-1",
        variant_title: "Black / M",
        variant_sku: "BLK-M",
        supplier_sku: null,
        purchase_unit: "box",
        pack_size: 10,
        moq: 1,
        unit_price: "100.00",
        base_unit_price: 10.5,
        currency: "USD",
        is_preferred: false,
        is_lowest_price: true,
        is_effective: true,
      },
      {
        id: "q-2",
        supplier_id: "s-2",
        supplier_name: "Beta",
        supplier_code: "BET",
        variant_id: "var-1",
        variant_title: "Black / M",
        variant_sku: "BLK-M",
        supplier_sku: null,
        purchase_unit: "box",
        pack_size: 10,
        moq: 1,
        unit_price: "110.00",
        base_unit_price: 11.25,
        currency: "USD",
        is_preferred: true,
        is_lowest_price: false,
        is_effective: true,
      },
      {
        id: "q-future",
        supplier_id: "s-3",
        supplier_name: "Future",
        supplier_code: "FUT",
        variant_id: null,
        variant_title: null,
        variant_sku: null,
        supplier_sku: null,
        purchase_unit: "unit",
        pack_size: 1,
        moq: 1,
        unit_price: "5.00",
        base_unit_price: 5,
        currency: "USD",
        is_preferred: true,
        is_lowest_price: true,
        is_effective: false,
      },
    ];
    const synced = computeSyncedCostsFromQuotes({
      supplierQuotes: quotes,
      hasVariants: true,
      variants: [sampleVariant({ id: "var-1", cost: "0" })],
    });
    expect(synced.syncedCount).toBe(2);
    expect(synced.nextProductCost).toBe("11.25");
    expect(synced.nextVariants[0].cost).toBe("11.25");
  });

  it("resets transient quote/inventory state across product switches and blocks foreign variant_id leakage", () => {
    const resetA = createProductEditorResetState();
    resetA.quoteDraft.variant_id = "var-product-a";
    resetA.quoteDraft.supplier_id = "sup-a";
    resetA.newAdjust.variantId = "var-product-a";
    resetA.newAdjust.targetStock = "99";

    const resetB = createProductEditorResetState();
    expect(resetB.quoteDraft).toEqual(DEFAULT_QUOTE_DRAFT);
    expect(resetB.newAdjust).toEqual(DEFAULT_NEW_ADJUST);
    expect(resetB.supplierQuotes).toEqual([]);
    expect(resetB.locationInventoryRows).toEqual([]);
    expect(resetB.inventoryDrafts).toEqual({});

    // Single-SKU product B must never inherit Product A's variant_id even if draft state were stale
    const singleSkuPayload = buildSupplierQuoteCreatePayload({
      quoteDraft: {
        ...DEFAULT_QUOTE_DRAFT,
        supplier_id: "sup-1",
        variant_id: "var-product-a",
        unit_price: "48.50",
      },
      hasVariants: false,
      variants: [],
    });
    expect(singleSkuPayload.variant_id).toBeNull();
    expect(singleSkuPayload.unit_price).toBe(48.5);

    // Multi-variant product C rejects foreign variant_id not present in Product C's saved variants
    const foreignVariantPayload = buildSupplierQuoteCreatePayload({
      quoteDraft: {
        ...DEFAULT_QUOTE_DRAFT,
        supplier_id: "sup-1",
        variant_id: "var-product-a",
        unit_price: "48.50",
      },
      hasVariants: true,
      variants: [sampleVariant({ id: "var-product-c" })],
    });
    expect(foreignVariantPayload.variant_id).toBeNull();

    const validVariantPayload = buildSupplierQuoteCreatePayload({
      quoteDraft: {
        ...DEFAULT_QUOTE_DRAFT,
        supplier_id: "sup-1",
        variant_id: "var-product-c",
        unit_price: "48.50",
      },
      hasVariants: true,
      variants: [sampleVariant({ id: "var-product-c" })],
    });
    expect(validVariantPayload.variant_id).toBe("var-product-c");

    // Localized catalog subtitle key used directly by /admin/products PageHeader
    expect(translate("en", "products.manage_catalog_desc")).toBe("Manage your product catalog");
    expect(translate("pt", "products.manage_catalog_desc")).toBe("Gerencie seu catálogo de produtos");
    expect(translate("zh", "products.manage_catalog_desc")).toBe("管理商品目录与价格");
  });

  it("supports stateful Demo Mode admin product editing, supplier quotes, and Shopify import reconciliation", async () => {
    const demoAdmin = await import("@/lib/demo/admin-runtime");

    const detail = demoAdmin.demoGetAdminProductDetail("prod-1");
    expect(detail?.id).toBe("prod-1");
    expect(detail?.categories).toBeTruthy();

    const updated = demoAdmin.demoUpdateAdminProduct("prod-1", { title: "Demo Strategy Pro" });
    expect(updated.data?.title).toBe("Demo Strategy Pro");

    const savedImgs = demoAdmin.demoSaveProductImages("prod-1", [
      { src: "/images/catalog/business-meeting-2.jpg", alt: "Cover", position: 1 },
    ]);
    expect(savedImgs).toHaveLength(1);
    expect(demoAdmin.demoListProductImages("prod-1")[0]?.alt).toBe("Cover");

    const q1 = demoAdmin.demoUpsertProductSupplierQuote("prod-1", {
      supplier_id: "11111111-1111-4111-8111-111111111111",
      purchase_unit: "box",
      pack_size: 10,
      moq: 2,
      unit_price: 150,
      currency: "MZN",
      is_preferred: true,
    });
    expect(q1.base_unit_cost).toBe("15.00");
    expect(demoAdmin.demoListProductSupplierQuotes("prod-1").quotes).toHaveLength(1);

    const toggled = demoAdmin.demoSetPreferredSupplierQuote("prod-1", q1.id, { is_preferred: true, is_active: false });
    expect(toggled.is_active).toBe(false);

    const sess = demoAdmin.demoCreateImportSession({
      source: "shopify",
      source_store: "unit-demo.myshopify.com",
      expected_jobs: ["products", "customers", "orders"],
      customer_link_strategy: "auto_create_user",
    });
    expect(sess.session_id).toBeTruthy();

    const pRes = demoAdmin.demoReceiveImportProducts(sess.session_id, {
      source: "shopify",
      source_store: "unit-demo.myshopify.com",
      schema_version: "1.0",
      records: [
        {
          source_id: "sp-1",
          title: "Solar Kit",
          description: null,
          vendor: null,
          type: "physical",
          tags: [],
          status: "active",
          images: [],
          variants: [
            {
              source_id: "sv-1",
              title: "Default",
              sku: "SK-01",
              barcode: null,
              price: "99.00",
              compare_at_price: null,
              cost: null,
              inventory_quantity: 5,
              weight: null,
              weight_unit: null,
              options: {},
            },
          ],
        },
      ],
    });
    expect(pRes.ok).toBe(true);
    expect(pRes.success).toBe(1);

    const cRes = demoAdmin.demoReceiveImportCustomers(sess.session_id, {
      source: "shopify",
      source_store: "unit-demo.myshopify.com",
      schema_version: "1.0",
      records: [
        {
          source_id: "sc-1",
          email: "ana@solar.co.mz",
          first_name: "Ana",
          last_name: "Silva",
          phone: null,
          accepts_marketing: false,
          tags: [],
          note: null,
          addresses: [],
        },
      ],
    });
    expect(cRes.ok).toBe(true);

    const oRes = demoAdmin.demoReceiveImportOrders(sess.session_id, {
      source: "shopify",
      source_store: "unit-demo.myshopify.com",
      schema_version: "1.0",
      records: [
        {
          source_id: "so-1",
          order_number: "#1001",
          customer_source_id: "sc-1",
          email: "ana@solar.co.mz",
          financial_status: "paid",
          fulfillment_status: "fulfilled",
          currency: "USD",
          total_price: "99.00",
          subtotal_price: "99.00",
          tax_price: "0.00",
          discount_amount: "0.00",
          shipping_price: "0.00",
          discount_codes: [],
          note: null,
          created_at: "2026-12-29T00:00:00Z",
          shipping_address: null,
          billing_address: null,
          line_items: [
            {
              product_source_id: "sp-1",
              variant_source_id: "sv-1",
              title: "Solar Kit",
              sku: "SK-01",
              quantity: 1,
              price: "99.00",
            },
          ],
        },
      ],
    });
    expect(oRes.ok).toBe(true);

    const reconciled = demoAdmin.demoGetImportSessionDetail(sess.session_id);
    expect(reconciled.status).toBe("completed");
    expect(reconciled.reconciliation?.completed).toBe(true);
    expect(reconciled.reconciliation?.order_totals.count).toBe(1);
    expect(reconciled.reconciliation?.order_totals.paid_amount).toBe(99);
    expect(demoAdmin.demoListImportSessions({ source: "shopify" }).total).toBeGreaterThanOrEqual(1);
  });
});
