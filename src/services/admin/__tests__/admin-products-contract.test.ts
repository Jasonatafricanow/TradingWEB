import { afterEach, describe, expect, it, vi } from "vitest";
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
