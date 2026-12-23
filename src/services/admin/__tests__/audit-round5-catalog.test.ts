import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeProductPayload } from "@/services/admin/product-payload";
import {
  DEFAULT_FORM,
  buildProductSaveRequest,
  buildVariantDiff,
  type ProductVariant,
} from "@/app/admin/products/product-editor-state";
import { normalizeFolder } from "@/services/media/media-storage";
import {
  validateCustomers,
  validateDiscounts,
  validateOrders,
  validateOrdersWithReferences,
  validateProducts,
  validateRedirects,
} from "@/services/import/validator";
import { ValidationError } from "@/lib/errors";
import { translate } from "@/i18n";

function makeVariant(overrides: Partial<ProductVariant> = {}): ProductVariant {
  return {
    id: "var-1",
    title: "Small",
    sku: "SKU-S",
    barcode: "BAR-S",
    price: "10.00",
    compare_at_price: "",
    cost: "5.00",
    stock: "10",
    weight: "0.50",
    weight_unit: "kg",
    option1: "S",
    option2: "",
    option3: "",
    is_default: true,
    image: "",
    ...overrides,
  };
}

describe("Round 5 Catalog Audit Regressions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.doUnmock("@/lib/db");
    vi.doUnmock("@/config/constants");
    vi.doUnmock("drizzle-orm");
    vi.doUnmock("@/services/auth/auth-middleware");
    vi.doUnmock("@/services/admin/audit-service");
    vi.doUnmock("@/services/admin/product-type-service");
    vi.doUnmock("@/services/products/variant-service");
    vi.doUnmock("@/services/media/media-storage");
    vi.doUnmock("@/services/media/media-usage-service");
    vi.doUnmock("@/services/import/session-service");
    vi.doUnmock("@/services/import/source-mapping");
    vi.doUnmock("@/lib/image-url");
  });

  // -------------------------------------------------------------------------
  // [P1 #1] Price validation on create & update + [P2 #14] Slug normalization
  // -------------------------------------------------------------------------
  describe("Item 1 & 14: product payload price validation and slug normalization", () => {
    it("rejects negative, NaN, blank, and boolean price values", () => {
      expect(() => normalizeProductPayload({ price: -1 })).toThrow(ValidationError);
      expect(() => normalizeProductPayload({ price: "-0.01" })).toThrow(ValidationError);
      expect(() => normalizeProductPayload({ price: "abc" })).toThrow(ValidationError);
      expect(() => normalizeProductPayload({ price: "" })).toThrow(ValidationError);
      expect(() => normalizeProductPayload({ price: "   " })).toThrow(ValidationError);
      expect(() => normalizeProductPayload({ price: null })).toThrow(ValidationError);
      expect(() => normalizeProductPayload({ price: true })).toThrow(ValidationError);
      expect(() => normalizeProductPayload({ price: Number.POSITIVE_INFINITY })).toThrow(ValidationError);
    });

    it("normalizes valid non-negative prices and strips leading/trailing slashes on slug", () => {
      expect(normalizeProductPayload({ price: 0, slug: "///winter-coat///" })).toEqual({
        price: "0.00",
        slug: "winter-coat",
      });
      expect(normalizeProductPayload({ price: "19.5", slug: "///" })).toEqual({
        price: "19.50",
        slug: null,
      });
    });

    it("POST /api/admin/products rejects negative/non-numeric price with 400 and maps ER_DUP_ENTRY slug to 409", async () => {
      vi.resetModules();
      const insertedPayloads: Array<Record<string, unknown>> = [];
      let throwDupSlug = false;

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
        logActionSafely: vi.fn().mockResolvedValue(undefined),
      }));
      vi.doMock("@/lib/db", () => ({
        db: {
          transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
            const tx = {
              insert: () => ({
                values: async (val: Record<string, unknown>) => {
                  if (throwDupSlug) {
                    const err = Object.assign(new Error("Duplicate entry for key 'products_slug_unique'"), {
                      code: "ER_DUP_ENTRY",
                      errno: 1062,
                    });
                    throw err;
                  }
                  insertedPayloads.push(val);
                },
              }),
              select: () => ({
                from: () => ({
                  where: () => ({
                    limit: async () => [{ id: "p-1", ...(insertedPayloads[insertedPayloads.length - 1] ?? {}) }],
                    orderBy: async () => [],
                  }),
                }),
              }),
            };
            return fn(tx);
          },
        },
      }));

      const { POST } = await import("@/app/api/admin/products/route");

      const negRes = await POST(
        new Request("http://localhost/api/admin/products", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Hat",
            category_id: "cat-1",
            type: "physical",
            price: "-5",
            publish_status: "draft",
          }),
        }),
      );
      expect(negRes.status).toBe(400);

      const nanRes = await POST(
        new Request("http://localhost/api/admin/products", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Hat",
            category_id: "cat-1",
            type: "physical",
            price: "not-a-number",
            publish_status: "draft",
          }),
        }),
      );
      expect(nanRes.status).toBe(400);

      // Item 10: omitting publish_status with default status "active" resolves to published -> must enforce readiness
      const bypassRes = await POST(
        new Request("http://localhost/api/admin/products", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Incomplete Active Product",
            category_id: "cat-1",
            type: "physical",
            price: "25.00",
          }),
        }),
      );
      expect(bypassRes.status).toBe(400);
      const bypassJson = await bypassRes.json();
      expect(bypassJson.error?.code).toBe("PUBLISH_READINESS_FAILED");

      // Item 14: slug normalization & duplicate slug -> 409
      const okRes = await POST(
        new Request("http://localhost/api/admin/products", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Draft Hat",
            category_id: "cat-1",
            type: "physical",
            price: "10.00",
            slug: "//summer-hat//",
            publish_status: "draft",
          }),
        }),
      );
      expect(okRes.status).toBe(200);
      expect(insertedPayloads[0]?.slug).toBe("summer-hat");
      const okJson = await okRes.json();
      expect(Array.isArray(okJson.variants)).toBe(true);

      throwDupSlug = true;
      const dupRes = await POST(
        new Request("http://localhost/api/admin/products", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Draft Hat 2",
            category_id: "cat-1",
            type: "physical",
            price: "10.00",
            slug: "/summer-hat/",
            publish_status: "draft",
          }),
        }),
      );
      expect(dupRes.status).toBe(409);
      const dupJson = await dupRes.json();
      expect(dupJson.error?.code).toBe("DUPLICATE_SLUG");
    });
  });

  // -------------------------------------------------------------------------
  // [P1 #2] Variant optimistic concurrency
  // -------------------------------------------------------------------------
  describe("Item 2: variant optimistic concurrency", () => {
    it("includes full snapshots for unchanged variants and emits empty expected_variants when adding first variant", () => {
      const v1 = makeVariant({ id: "v1", title: "S", price: "10.00" });
      const v2 = makeVariant({ id: "v2", title: "M", price: "20.00", is_default: false });
      const editedV1 = { ...v1, price: "15.00" };

      const diff = buildVariantDiff([v1, v2], true, [editedV1, v2], true);
      expect(diff.changed).toBe(true);
      expect(diff.expectedVariants).toHaveLength(2);
      expect(diff.expectedVariants?.find((v) => v.id === "v2")).toMatchObject({
        id: "v2",
        title: "M",
        price: "20.00",
      });

      const firstAddPlan = buildProductSaveRequest({
        initialForm: { ...DEFAULT_FORM, title: "Tee", price: "10.00", category_id: "c1" },
        currentForm: { ...DEFAULT_FORM, title: "Tee", price: "10.00", category_id: "c1" },
        variantsLoadState: "loaded",
        initialVariants: [],
        initialHasVariants: false,
        currentVariants: [makeVariant({ id: undefined, title: "L", price: "12.00" })],
        currentHasVariants: true,
        imagesLoadState: "loaded",
        initialImages: [],
        currentImages: [],
      });
      expect(firstAddPlan.productBody.expected_variants).toEqual([]);
    });

    it("rejects save with 409 PRODUCT_CONFLICT when another admin modified an unchanged variant or added a new variant", async () => {
      vi.resetModules();
      const dbVariantsState: Array<Record<string, unknown>> = [
        { id: "v1", product_id: "p1", title: "S", sku: "S", barcode: null, price: "10.00", compare_at_price: null, cost: "5.00", weight: null, weight_unit: "kg", option1: "S", option2: null, option3: null, is_default: true, image: null, position: 1 },
        { id: "v2", product_id: "p1", title: "M", sku: "M", barcode: null, price: "25.00", compare_at_price: null, cost: "5.00", weight: null, weight_unit: "kg", option1: "M", option2: null, option3: null, is_default: false, image: null, position: 2 },
        { id: "v-new-concurrent", product_id: "p1", title: "XL", sku: "XL", barcode: null, price: "30.00", compare_at_price: null, cost: "5.00", weight: null, weight_unit: "kg", option1: "XL", option2: null, option3: null, is_default: false, image: null, position: 3 },
      ];

      vi.doMock("@/lib/db", async () => {
        const schema = await import("@/storage/database/shared/schema");
        return {
          db: {
            transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
              const tx = {
                select: () => ({
                  from: (table: unknown) => ({
                    where: () => ({
                      for: () => ({
                        limit: async () =>
                          table === schema.products
                            ? [{ id: "p1", title: "Tee", price: "10.00", status: "inactive", publish_status: "draft" }]
                            : [],
                      }),
                      orderBy: () => ({
                        for: async () => (table === schema.productVariants ? dbVariantsState : []),
                      }),
                    }),
                  }),
                }),
              };
              return fn(tx);
            },
          },
        };
      });

      const { updateAdminProduct } = await import("@/services/admin/product-edit-service");

      await expect(
        updateAdminProduct("p1", {
          variants: [
            { id: "v1", title: "S", sku: "S", price: "15.00", is_default: true },
            { id: "v2", title: "M", sku: "M", price: "20.00", is_default: false },
          ],
          expected_variants: [
            { id: "v1", title: "S", sku: "S", price: "10.00", is_default: true },
            { id: "v2", title: "M", sku: "M", price: "20.00", is_default: false },
          ],
        }),
      ).rejects.toSatisfy((err: unknown) => {
        if (!err || typeof err !== "object") return false;
        const e = err as { name?: string; status?: number; code?: string; details?: { conflicts?: Array<{ variant_id?: string; field: string; expected: string | null; current: string | null }> } };
        if (e.name !== "ConflictError" || e.status !== 409 || e.code !== "PRODUCT_CONFLICT") return false;
        const conflicts = e.details?.conflicts ?? [];
        const hasV2PriceConflict = conflicts.some(
          (c) => c.variant_id === "v2" && c.field === "price" && c.expected === "20.00" && c.current === "25.00",
        );
        const hasConcurrentNewConflict = conflicts.some(
          (c) => c.variant_id === "v-new-concurrent" && c.field === "existence" && c.expected === "absent" && c.current === "present",
        );
        return hasV2PriceConflict && hasConcurrentNewConflict;
      });
    });
  });

  // -------------------------------------------------------------------------
  // [P1 #3] Variant deletion guards (stock, PO items, zero-stock cleanup)
  // -------------------------------------------------------------------------
  describe("Item 3: guard variant deletion against non-zero stock, PO FK, and orphan inventory", () => {
    it("blocks variant deletion on non-zero stock or PO/receipt reference and cleans zero-stock inventory + mappings", async () => {
      const schema = await import("@/storage/database/shared/schema");
      const { deleteVariantsSafelyWithTx } = await import("@/services/products/variant-service");

      const makeTx = (opts: { stock?: number; poRef?: boolean; receiptRef?: boolean }) => {
        const deletedTables: string[] = [];
        const tx = {
          select: () => ({
            from: (table: unknown) => ({
              where: () => {
                if (table === schema.inventory) {
                  return Promise.resolve(opts.stock ? [{ variant_id: "v-del", stock: opts.stock }] : []);
                }
                if (table === schema.posPurchaseOrderItems) {
                  return { limit: async () => (opts.poRef ? [{ variant_id: "v-del" }] : []) };
                }
                if (table === schema.posPurchaseReceiptItems) {
                  return { limit: async () => (opts.receiptRef ? [{ variant_id: "v-del" }] : []) };
                }
                return Promise.resolve([]);
              },
            }),
          }),
          delete: (table: unknown) => ({
            where: async () => {
              if (table === schema.inventory) deletedTables.push("inventory");
              else if (table === schema.externalSourceMappings) deletedTables.push("external_source_mappings");
              else if (table === schema.productVariants) deletedTables.push("product_variants");
            },
          }),
        };
        return { tx: tx as never, deletedTables };
      };

      const withStock = makeTx({ stock: 5 });
      await expect(deleteVariantsSafelyWithTx("p1", ["v-del"], withStock.tx)).rejects.toMatchObject({
        name: "ConflictError",
        status: 409,
        code: "VARIANT_HAS_STOCK",
      });
      expect(withStock.deletedTables).toEqual([]);

      const withPo = makeTx({ poRef: true });
      await expect(deleteVariantsSafelyWithTx("p1", ["v-del"], withPo.tx)).rejects.toMatchObject({
        name: "ConflictError",
        status: 409,
        code: "VARIANT_IN_USE",
      });
      expect(withPo.deletedTables).toEqual([]);

      const withReceipt = makeTx({ receiptRef: true });
      await expect(deleteVariantsSafelyWithTx("p1", ["v-del"], withReceipt.tx)).rejects.toMatchObject({
        name: "ConflictError",
        status: 409,
        code: "VARIANT_IN_USE",
      });
      expect(withReceipt.deletedTables).toEqual([]);

      const safe = makeTx({});
      await deleteVariantsSafelyWithTx("p1", ["v-del"], safe.tx);
      expect(safe.deletedTables).toEqual(["inventory", "external_source_mappings", "product_variants"]);
    });
  });

  // -------------------------------------------------------------------------
  // [P1 #4] SKU-mode bulk matching excluded_ids & out_of_stock tab alignment
  // -------------------------------------------------------------------------
  describe("Item 4: SKU-mode bulk matching excluded_ids and whole_out_of_stock tab", () => {
    it("excludes parent product when a variant ID is in excluded_ids in SKU matching mode", async () => {
      vi.resetModules();
      const executeMock = vi.fn().mockResolvedValueOnce([
        [
          { row_id: "var-1", product_id: "prod-1", variant_id: "var-1" },
          { row_id: "var-2", product_id: "prod-1", variant_id: "var-2" },
          { row_id: "var-3", product_id: "prod-2", variant_id: "var-3" },
        ],
      ]);

      vi.doMock("@/lib/db", () => ({
        db: {
          $client: { execute: executeMock },
        },
      }));

      const { resolveTargetProductIds } = await import("@/services/admin/product-bulk-service");
      const resolved = await resolveTargetProductIds({
        selection_mode: "matching",
        granularity: "sku",
        excluded_ids: ["var-1"],
        filters: { granularity: "sku", view: "variant_out_of_stock" },
      });

      expect(resolved).toEqual(["prod-2"]);
      const sqlQuery = String(executeMock.mock.calls[0][0]);
      expect(sqlQuery).toContain("LEFT JOIN product_variants pv");
    });

    it("keeps whole_out_of_stock distinct from variant_out_of_stock in products page tabs", () => {
      const helpersSrc = readFileSync(
        resolve(process.cwd(), "src/app/admin/products/product-catalog-helpers.ts"),
        "utf8",
      );
      expect(helpersSrc).toContain('{ key: "whole_out_of_stock", labelKey: "products.view_whole_out_of_stock"');
      expect(helpersSrc).toContain('{ key: "variant_out_of_stock", labelKey: "products.view_variant_out_of_stock"');
    });

    it("renders products.variant_oos_badge via translate(locale, ...) in ZH/EN/PT instead of humanized key fallback", () => {
      const columnsSrc = readFileSync(
        resolve(process.cwd(), "src/app/admin/products/_components/product-columns.tsx"),
        "utf8",
      );
      expect(columnsSrc).toContain('translate(locale, "products.variant_oos_badge", { count: oosVariants })');
      expect(columnsSrc).not.toContain('t("products.variant_oos_badge"');
      expect(translate("zh", "products.variant_oos_badge", { count: 2 })).toBe("2 个规格断货");
      expect(translate("en", "products.variant_oos_badge", { count: 2 })).toBe("2 variant OOS");
      expect(translate("pt", "products.variant_oos_badge", { count: 2 })).toBe("2 var. sem estoque");
    });
  });

  // -------------------------------------------------------------------------
  // [P1 #5] Product delete & bulk delete guards + transaction + mapping cleanup
  // -------------------------------------------------------------------------
  describe("Item 5: product delete and bulk delete guards & external mapping cleanup", () => {
    it("blocks deleteProduct with 409 when referenced by orders, transfers, POs, or non-zero stock, and cleans mappings when safe", async () => {
      vi.resetModules();
      const schema = await import("@/storage/database/shared/schema");
      const scenario = { orderRef: false, transferRef: false, poRef: false, stockRef: false };
      const deletedTables: string[] = [];
      let txCount = 0;

      vi.doMock("@/config/constants", () => ({ IS_DEMO_MODE: false }));
      vi.doMock("@/lib/db", () => ({
        db: {
          transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
            txCount++;
            const tx = {
              select: () => ({
                from: (table: unknown) => ({
                  where: () => {
                    if (table === schema.orderItems) {
                      return { limit: async () => (scenario.orderRef ? [{ product_id: "p1" }] : []) };
                    }
                    if (table === schema.transferItems) {
                      return { limit: async () => (scenario.transferRef ? [{ product_id: "p1" }] : []) };
                    }
                    if (table === schema.posPurchaseOrderItems) {
                      return { limit: async () => (scenario.poRef ? [{ product_id: "p1" }] : []) };
                    }
                    if (table === schema.posPurchaseReceiptItems) {
                      return { limit: async () => [] };
                    }
                    if (table === schema.inventory) {
                      return { limit: async () => (scenario.stockRef ? [{ product_id: "p1" }] : []) };
                    }
                    if (table === schema.productVariants) return Promise.resolve([{ id: "v1" }]);
                    if (table === schema.productImages) return Promise.resolve([{ id: "img1" }]);
                    return Promise.resolve([]);
                  },
                }),
              }),
              delete: (table: unknown) => ({
                where: async () => {
                  if (table === schema.externalSourceMappings) deletedTables.push("external_source_mappings");
                  if (table === schema.products) deletedTables.push("products");
                },
              }),
            };
            return fn(tx);
          },
        },
      }));

      const { deleteProduct, bulkDeleteProducts } = await import("@/services/admin/products-service");

      scenario.orderRef = true;
      await expect(deleteProduct("p1")).rejects.toMatchObject({ name: "ConflictError", status: 409 });
      scenario.orderRef = false;

      scenario.transferRef = true;
      await expect(deleteProduct("p1")).rejects.toMatchObject({ name: "ConflictError", status: 409 });
      scenario.transferRef = false;

      scenario.poRef = true;
      await expect(bulkDeleteProducts(["p1"])).rejects.toMatchObject({ name: "ConflictError", status: 409 });
      scenario.poRef = false;

      scenario.stockRef = true;
      await expect(bulkDeleteProducts(["p1"])).rejects.toMatchObject({ name: "ConflictError", status: 409 });
      scenario.stockRef = false;

      const res = await bulkDeleteProducts(["p1"]);
      expect(res).toEqual({ deleted: 1 });
      expect(txCount).toBe(5);
      expect(deletedTables).toEqual([
        "external_source_mappings",
        "external_source_mappings",
        "external_source_mappings",
        "products",
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // [P1 #6 & P2 #12] Media validation, atomic delete, original_url usage, normalizeFolder
  // -------------------------------------------------------------------------
  describe("Item 6 & 12: media URL validation, atomic delete, original_url count, and normalizeFolder", () => {
    it("rejects . and .. segments in normalizeFolder", () => {
      expect(normalizeFolder("..")).toBe("media");
      expect(normalizeFolder(".")).toBe("media");
      expect(normalizeFolder("../../etc/passwd")).toBe("etc/passwd");
      expect(normalizeFolder("products/../banners/./hero")).toBe("products/banners/hero");
    });

    it("rejects unsafe replace_with_url with 400 ValidationError", async () => {
      vi.resetModules();
      vi.doMock("@/lib/db", () => ({
        db: {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => [{ id: "m1", url: "/uploads/old.png", filename: "old.png" }],
              }),
            }),
          }),
        },
      }));

      const { replaceAndOptionalDeleteMedia } = await import("@/services/media/media-usage-service");
      await expect(
        replaceAndOptionalDeleteMedia({
          sourceMediaId: "m1",
          replaceWithUrl: "javascript:alert(1)",
          deleteSource: true,
        }),
      ).rejects.toMatchObject({ name: "ValidationError", status: 400 });

      await expect(
        replaceAndOptionalDeleteMedia({
          sourceMediaId: "m1",
          replaceWithUrl: "http://169.254.169.254/latest/meta-data",
          deleteSource: true,
        }),
      ).rejects.toMatchObject({ name: "ValidationError", status: 400 });
    });

    it("counts product_images.original_url in attachMediaUsageCounts without double-counting", async () => {
      vi.resetModules();
      const schema = await import("@/storage/database/shared/schema");
      vi.doMock("@/lib/db", () => ({
        db: {
          select: () => ({
            from: (table: unknown) => ({
              where: async () => {
                if (table === schema.products) return [];
                if (table === schema.productImages) {
                  return [
                    { id: "pi-1", src: "/uploads/mirrored.png", original_url: "/uploads/orig.png" },
                    { id: "pi-2", src: "/uploads/orig.png", original_url: "/uploads/orig.png" },
                  ];
                }
                if (table === schema.productVariants) return [];
                return [];
              },
            }),
          }),
        },
      }));

      const { attachMediaUsageCounts } = await import("@/services/media/media-usage-service");
      const [item] = await attachMediaUsageCounts([
        { id: "m1", url: "/uploads/orig.png", filename: "orig.png" },
      ]);
      expect(item.usage_count).toBe(2);
    });

    it("DELETE /api/admin/media checks references & deletes DB row atomically before removing storage object", async () => {
      vi.resetModules();
      const events: string[] = [];

      vi.doMock("@/services/auth/auth-middleware", async () => {
        const { errorResponse } = await vi.importActual<typeof import("@/services/auth/auth-middleware")>(
          "@/services/auth/auth-middleware",
        );
        return {
          requireStaffRole: vi.fn().mockResolvedValue(undefined),
          requireUser: vi.fn().mockResolvedValue({ id: "admin-1" }),
          errorResponse,
        };
      });
      vi.doMock("@/services/admin/audit-service", () => ({
        logAction: vi.fn().mockImplementation(async () => { events.push("audit"); }),
        logActionSafely: vi.fn(),
      }));
      vi.doMock("@/services/media/media-storage", () => ({
        deleteMediaStorageObject: vi.fn().mockImplementation(async () => { events.push("storage_delete"); }),
      }));
      vi.doMock("@/services/media/media-usage-service", () => ({
        attachMediaUsageCounts: vi.fn(),
        findMediaReferences: vi.fn().mockImplementation(async () => {
          events.push("check_refs");
          return [];
        }),
        replaceAndOptionalDeleteMedia: vi.fn(),
      }));
      vi.doMock("@/lib/db", () => ({
        db: {
          transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
            const tx = {
              select: () => ({
                from: () => ({
                  where: () => ({
                    for: () => ({
                      limit: async () => [{ id: "m1", url: "/uploads/a.png", filename: "a.png" }],
                    }),
                  }),
                }),
              }),
              delete: () => ({
                where: async () => { events.push("db_delete"); },
              }),
            };
            return fn(tx);
          },
        },
      }));

      const { DELETE } = await import("@/app/api/admin/media/route");
      const res = await DELETE(new Request("http://localhost/api/admin/media?id=m1", { method: "DELETE" }) as never);
      expect(res.status).toBe(200);
      expect(events).toEqual(["check_refs", "db_delete", "audit", "storage_delete"]);
    });
  });

  // -------------------------------------------------------------------------
  // [P1 #7] CSV Product Import
  // -------------------------------------------------------------------------
  describe("Item 7: CSV product import upsert preservation, sold status, publish_status, barcode check", () => {
    it("preserves omitted columns in upsert, syncs publish_status, supports sold, and enforces barcode uniqueness", async () => {
      vi.resetModules();
      const schema = await import("@/storage/database/shared/schema");
      const updatedPayloads: Array<Record<string, unknown>> = [];
      const insertedPayloads: Array<Record<string, unknown>> = [];

      const existingProd = {
        id: "p-existing",
        title: "Old Title",
        title_pt: "Titulo PT",
        description_pt: "Desc PT",
        vendor: "KeepVendor",
        price: "10.00",
        status: "active",
        publish_status: "published",
        published_at: new Date("2026-01-01T00:00:00Z"),
        barcode: "BAR-OWN",
      };

      vi.doMock("drizzle-orm", async (importOriginal) => ({
        ...(await importOriginal<typeof import("drizzle-orm")>()),
        eq: (col: unknown, value: unknown) => ({ col, value }),
      }));
      vi.doMock("@/services/auth/auth-middleware", () => ({
        requireStaffRole: vi.fn().mockResolvedValue(undefined),
        errorResponse: (err: unknown) => Response.json({ error: String(err) }, { status: 500 }),
      }));
      vi.doMock("@/services/admin/product-type-service", () => ({
        listProductTypes: vi.fn().mockResolvedValue({ data: [{ code: "physical" }, { code: "custom_kit" }], error: null }),
      }));
      vi.doMock("@/lib/db", () => ({
        db: {
          select: () => ({
            from: (table: unknown) => {
              if (table === schema.categories) {
                return Promise.resolve([{ id: "cat-1", name: "Tools", name_en: null }]);
              }
              return {
                where: (cond: { col?: unknown; value?: string }) => ({
                  limit: async () => {
                    if (cond.value === "p-existing") return [existingProd];
                    if (cond.value === "BAR-OTHER") return [{ id: "p-other" }];
                    if (cond.value === "BAR-OWN") return [{ id: "p-existing" }];
                    return [];
                  },
                }),
              };
            },
          }),
          transaction: async (fn: (tx: unknown) => Promise<void>) => {
            const tx = {
              update: () => ({
                set: (payload: Record<string, unknown>) => ({
                  where: async () => {
                    updatedPayloads.push(payload);
                  },
                }),
              }),
              insert: () => ({
                values: async (payload: Record<string, unknown>) => {
                  insertedPayloads.push(payload);
                },
              }),
            };
            await fn(tx);
          },
        },
      }));

      const { POST } = await import("@/app/api/admin/products/import/route");

      // 1. Upsert with only Product_ID, Title, Price, Category, Status="sold" (omits Title_PT, Vendor, etc.)
      const upsertRes = await POST(
        new Request("http://localhost/api/admin/products/import", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "upsert",
            products: [
              { Product_ID: "p-existing", Title: "Updated Title", Price: "15.00", Category: "Tools", Status: "sold" },
            ],
          }),
        }) as never,
      );
      const upsertJson = await upsertRes.json();
      expect(upsertJson).toMatchObject({ imported: 1, updated: 1, failed: 0 });
      expect(updatedPayloads[0]).toMatchObject({
        title: "Updated Title",
        price: "15.00",
        status: "sold",
        publish_status: "draft",
      });
      expect(updatedPayloads[0]).not.toHaveProperty("title_pt");
      expect(updatedPayloads[0]).not.toHaveProperty("description_pt");
      expect(updatedPayloads[0]).not.toHaveProperty("vendor");

      // 2. Upsert barcode collision with another product must fail
      const barcodeConflictRes = await POST(
        new Request("http://localhost/api/admin/products/import", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "upsert",
            products: [
              { Product_ID: "p-existing", Title: "Updated", Price: "15.00", Category: "Tools", Barcode: "BAR-OTHER" },
            ],
          }),
        }) as never,
      );
      const conflictJson = await barcodeConflictRes.json();
      expect(conflictJson).toMatchObject({ imported: 0, failed: 1 });

      // 3. Create with custom product type & status "sold" syncs publish_status="draft"
      const createRes = await POST(
        new Request("http://localhost/api/admin/products/import", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "create",
            products: [
              { Title: "Sold Kit", Price: "20.00", Category: "Tools", Type: "custom_kit", Status: "sold" },
            ],
          }),
        }) as never,
      );
      const createJson = await createRes.json();
      expect(createJson).toMatchObject({ imported: 1, created: 1, failed: 0 });
      expect(insertedPayloads[0]).toMatchObject({
        type: "custom_kit",
        status: "sold",
        publish_status: "draft",
      });
    });
  });

  // -------------------------------------------------------------------------
  // [P1 #8 & #5] External receiveProducts
  // -------------------------------------------------------------------------
  describe("Item 8 & 5: external receiveProducts warehouse failure, stale mapping, ledger, image mirror reset", () => {
    it("marks job failed and refreshes session when no active non-supplier warehouse exists", async () => {
      vi.resetModules();
      const jobUpdates: Array<Record<string, unknown>> = [];
      const refreshMock = vi.fn().mockResolvedValue(undefined);

      vi.doMock("@/services/import/session-service", () => ({
        refreshImportSessionStatus: refreshMock,
      }));
      vi.doMock("@/lib/db", () => ({
        db: {
          insert: () => ({ values: async () => {} }),
          update: () => ({
            set: (val: Record<string, unknown>) => ({
              where: async () => {
                jobUpdates.push(val);
              },
            }),
          }),
          select: () => ({
            from: () => ({
              where: () => ({
                orderBy: () => ({
                  limit: async () => [], // no active non-supplier warehouse
                }),
              }),
            }),
          }),
        },
      }));

      const { receiveProducts } = await import("@/services/import/product-receiver");
      await expect(
        receiveProducts(
          { session_id: "sess-1", source: "shopify", source_store: "s.myshopify.com", seller_id: "staff-1" },
          {
            schema_version: "1.0",
            source: "shopify",
            source_store: "s.myshopify.com",
            records: [{ source_id: "p1", title: "Test", variants: [{ source_id: "v1", price: "10.00" }] }],
          },
        ),
      ).rejects.toMatchObject({ name: "ValidationError", status: 400 });

      expect(jobUpdates.some((u) => u.status === "failed")).toBe(true);
      expect(refreshMock).toHaveBeenCalledWith("sess-1");
    });

    it("falls back to INSERT on stale mapping 0 affectedRows, logs inventory_transactions, syncs publish_status, and resets mirror_status on image URL change", async () => {
      vi.resetModules();
      const schema = await import("@/storage/database/shared/schema");
      const inserts: Array<{ table: string; values: Record<string, unknown> }> = [];
      const updates: Array<{ table: string; values: Record<string, unknown> }> = [];

      vi.doMock("@/services/import/session-service", () => ({
        refreshImportSessionStatus: vi.fn().mockResolvedValue(undefined),
      }));
      vi.doMock("@/services/import/source-mapping", () => ({
        findMapping: vi.fn().mockImplementation(async (key: { source_type: string }) => {
          if (key.source_type === "product") return { local_table: "products", local_id: "stale-prod-id" };
          if (key.source_type === "variant") return { local_table: "product_variants", local_id: "stale-var-id" };
          if (key.source_type === "image") return { local_table: "product_images", local_id: "img-1" };
          return null;
        }),
        upsertMapping: vi.fn().mockResolvedValue(undefined),
      }));
      vi.doMock("@/lib/image-url", () => ({
        isAllowedImageUrl: () => true,
      }));
      vi.doMock("@/lib/db", () => ({
        db: {
          insert: () => ({ values: async () => {} }),
          update: () => ({ set: () => ({ where: async () => [{ affectedRows: 1 }] }) }),
          select: () => ({
            from: () => ({
              where: () => ({
                orderBy: () => ({ limit: async () => [{ id: "wh-1" }] }),
              }),
            }),
          }),
          transaction: async (fn: (tx: unknown) => Promise<void>) => {
            const tx = {
              select: () => ({
                from: (table: unknown) => ({
                  where: () => ({
                    limit: async () => {
                      if (table === schema.categories) return [{ id: "cat-1" }];
                      if (table === schema.products) return [];
                      if (table === schema.inventory) return [{ id: "inv-1", stock: 2 }];
                      if (table === schema.productImages) {
                        return [{ id: "img-1", original_url: "https://cdn.example.com/old.jpg" }];
                      }
                      return [];
                    },
                  }),
                }),
              }),
              update: (table: unknown) => ({
                set: (values: Record<string, unknown>) => ({
                  where: async () => {
                    const name =
                      table === schema.products ? "products"
                      : table === schema.productVariants ? "product_variants"
                      : table === schema.productImages ? "product_images"
                      : table === schema.inventory ? "inventory"
                      : "other";
                    updates.push({ table: name, values });
                    // Simulate stale mapping: 0 affected rows for products & variants
                    if (table === schema.products || table === schema.productVariants) {
                      return [{ affectedRows: 0 }];
                    }
                    return [{ affectedRows: 1 }];
                  },
                }),
              }),
              insert: (table: unknown) => ({
                values: (values: Record<string, unknown>) => {
                  const name =
                    table === schema.products ? "products"
                    : table === schema.productVariants ? "product_variants"
                    : table === schema.inventoryTransactions ? "inventory_transactions"
                    : table === schema.importSessionImages ? "import_session_images"
                    : "other";
                  inserts.push({ table: name, values });
                  return {
                    onDuplicateKeyUpdate: async () => {},
                  };
                },
              }),
            };
            await fn(tx);
          },
        },
      }));

      const { receiveProducts } = await import("@/services/import/product-receiver");
      const res = await receiveProducts(
        { session_id: "sess-2", source: "shopify", source_store: "s.myshopify.com", seller_id: "staff-1" },
        {
          schema_version: "1.0",
          source: "shopify",
          source_store: "s.myshopify.com",
          records: [
            {
              source_id: "sp-1",
              title: "Widget",
              status: "draft",
              variants: [{ source_id: "sv-1", price: "12.00", inventory_quantity: 10 }],
              images: [{ url: "https://cdn.example.com/new.jpg", alt: "New" }],
            },
          ],
        },
      );

      expect(res.ok).toBe(true);
      // Stale product & variant fell back to INSERT with synced publish_status
      const prodInsert = inserts.find((i) => i.table === "products");
      expect(prodInsert?.values).toMatchObject({ id: "stale-prod-id", status: "inactive", publish_status: "draft" });
      expect(inserts.some((i) => i.table === "product_variants" && i.values.id === "stale-var-id")).toBe(true);
      // Inventory ledger recorded delta 10 - 2 = 8
      const ledgerInsert = inserts.find((i) => i.table === "inventory_transactions");
      expect(ledgerInsert?.values).toMatchObject({
        product_id: "stale-prod-id",
        variant_id: "stale-var-id",
        before_stock: 2,
        after_stock: 10,
        quantity: 8,
      });
      // Changed image original_url reset mirror_status to pending and updated src
      const imgUpdate = updates.find((u) => u.table === "product_images");
      expect(imgUpdate?.values).toMatchObject({
        original_url: "https://cdn.example.com/new.jpg",
        src: "https://cdn.example.com/new.jpg",
        mirror_status: "pending",
      });
    });
  });

  // -------------------------------------------------------------------------
  // [P1 #9] Supplier quote product_id ownership
  // -------------------------------------------------------------------------
  describe("Item 9: enforce product_id ownership in supplier quotes POST & PATCH", () => {
    it("rejects cross-product quote update in upsertSupplierSkuQuote and PATCH route", async () => {
      vi.resetModules();
      const schema = await import("@/storage/database/shared/schema");

      vi.doMock("@/lib/db", () => ({
        db: {
          transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
            const tx = {
              select: () => ({
                from: (table: unknown) => ({
                  where: () => ({
                    limit: async () => {
                      if (table === schema.suppliers) return [{ id: "sup-1", name: "Sup", is_active: true }];
                      if (table === schema.products) return [{ id: "prod-A", title: "A" }];
                      if (table === schema.supplierProducts) {
                        return [{ id: "q-1", supplier_id: "sup-1", product_id: "prod-B", variant_id: null }];
                      }
                      return [];
                    },
                  }),
                }),
              }),
              update: () => ({ set: () => ({ where: async () => {} }) }),
            };
            return fn(tx);
          },
        },
      }));

      const { upsertSupplierSkuQuote, updateSupplierSkuStatusOrPreferred } = await import(
        "@/services/admin/supplier-sourcing-service"
      );

      await expect(
        upsertSupplierSkuQuote({
          id: "q-1",
          supplier_id: "sup-1",
          product_id: "prod-A",
          unit_price: "10.00",
        }),
      ).rejects.toMatchObject({ name: "NotFoundError", status: 404 });

      await expect(
        updateSupplierSkuStatusOrPreferred("q-1", { is_preferred: true }, {}, undefined, "prod-A"),
      ).rejects.toMatchObject({ name: "NotFoundError", status: 404 });
    });
  });

  // -------------------------------------------------------------------------
  // [P1 #10] POST /api/admin/products/[id]/variants syncs min price & handles []
  // -------------------------------------------------------------------------
  describe("Item 10: POST /api/admin/products/[id]/variants syncs min price and handles empty []", () => {
    it("updates products.price to MIN(variant.price) and deletes variants safely on empty []", async () => {
      vi.resetModules();
      const schema = await import("@/storage/database/shared/schema");
      const productUpdates: Array<Record<string, unknown>> = [];
      const deleteVariantsMock = vi.fn().mockResolvedValue(undefined);
      const bulkSaveMock = vi.fn().mockResolvedValue({ count: 2, ids: ["v1", "v2"] });

      vi.doMock("@/services/auth/auth-middleware", async () => {
        const { errorResponse } = await vi.importActual<typeof import("@/services/auth/auth-middleware")>(
          "@/services/auth/auth-middleware",
        );
        return {
          requireStaffRole: vi.fn().mockResolvedValue(undefined),
          errorResponse,
        };
      });
      vi.doMock("@/services/products/variant-service", () => ({
        getVariants: vi.fn(),
        bulkSaveVariantsWithTx: bulkSaveMock,
        deleteVariantsSafelyWithTx: deleteVariantsMock,
      }));
      vi.doMock("@/lib/db", () => ({
        db: {
          transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
            const tx = {
              select: (fields?: Record<string, unknown>) => ({
                from: (table: unknown) => ({
                  where: () => {
                    if (table === schema.products) {
                      return { limit: async () => [{ id: "p1" }] };
                    }
                    if (table === schema.productVariants) {
                      if (fields && "minPrice" in fields) {
                        return Promise.resolve([{ minPrice: "12.50" }]);
                      }
                      return Promise.resolve([{ id: "v1" }, { id: "v2" }]);
                    }
                    return Promise.resolve([]);
                  },
                }),
              }),
              update: () => ({
                set: (vals: Record<string, unknown>) => ({
                  where: async () => {
                    productUpdates.push(vals);
                  },
                }),
              }),
            };
            return fn(tx);
          },
        },
      }));

      const { POST } = await import("@/app/api/admin/products/[id]/variants/route");

      const saveRes = await POST(
        new Request("http://localhost/api/admin/products/p1/variants", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ variants: [{ price: "12.50" }, { price: "25.00" }] }),
        }),
        { params: Promise.resolve({ id: "p1" }) },
      );
      expect(saveRes.status).toBe(200);
      expect(productUpdates[0]).toMatchObject({ price: "12.50" });

      const emptyRes = await POST(
        new Request("http://localhost/api/admin/products/p1/variants", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ variants: [] }),
        }),
        { params: Promise.resolve({ id: "p1" }) },
      );
      expect(emptyRes.status).toBe(200);
      expect(deleteVariantsMock).toHaveBeenCalledWith("p1", ["v1", "v2"], expect.anything());
    });
  });

  // -------------------------------------------------------------------------
  // [P2 #11] buildReconciliationSummary aggregates only latest job per type
  // -------------------------------------------------------------------------
  describe("Item 11: reconciliation summary aggregates errors from latest job per type", () => {
    it("ignores superseded failed job errors when a newer retry succeeded", async () => {
      vi.resetModules();
      const schema = await import("@/storage/database/shared/schema");

      vi.doMock("@/lib/db", () => ({
        db: {
          $client: {
            execute: vi
              .fn()
              .mockResolvedValueOnce([[]])
              .mockResolvedValueOnce([[{ order_count: 0, total_amount: 0, paid_amount: 0, currency: null, currency_count: 0 }]]),
          },
          select: () => ({
            from: (table: unknown) => {
              if (table === schema.importSessions) {
                return {
                  where: () => ({
                    limit: async () => [
                      {
                        id: "sess-1",
                        source: "shopify",
                        source_store: "s.myshopify.com",
                        status: "completed",
                        expected_jobs: ["products"],
                        customer_link_strategy: "auto_create_user",
                        started_at: new Date("2026-01-01T00:00:00Z"),
                        finished_at: new Date("2026-01-01T00:10:00Z"),
                      },
                    ],
                  }),
                };
              }
              if (table === schema.importJobs) {
                return {
                  where: async () => [
                    {
                      id: "job-old",
                      session_id: "sess-1",
                      job_type: "products",
                      status: "failed",
                      total_rows: 10,
                      success_rows: 8,
                      failed_rows: 2,
                      errors: [
                        { record_index: 0, code: "VALIDATION_FAILED", message: "bad" },
                        { record_index: 1, code: "VALIDATION_FAILED", message: "bad" },
                      ],
                      started_at: new Date("2026-01-01T00:01:00Z"),
                      finished_at: new Date("2026-01-01T00:02:00Z"),
                    },
                    {
                      id: "job-new",
                      session_id: "sess-1",
                      job_type: "products",
                      status: "completed",
                      total_rows: 10,
                      success_rows: 10,
                      failed_rows: 0,
                      errors: null,
                      started_at: new Date("2026-01-01T00:05:00Z"),
                      finished_at: new Date("2026-01-01T00:06:00Z"),
                    },
                  ],
                };
              }
              return {
                innerJoin: () => ({
                  where: () => ({
                    groupBy: async () => [],
                  }),
                }),
              };
            },
          }),
        },
      }));

      const { getImportSessionDetail } = await import("@/services/import/session-service");
      const detail = await getImportSessionDetail("sess-1");
      expect(detail.reconciliation?.total_errors).toBe(0);
      expect(detail.reconciliation?.errors_by_code).toEqual([]);
      expect(detail.reconciliation?.completed).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // [P2 #13] Categories & Product Types
  // -------------------------------------------------------------------------
  describe("Item 13: categories validation/404 and product types soft-delete restore + null clearing", () => {
    it("rejects empty/null name/type and empty body with 400 and returns 404 for missing category", async () => {
      vi.resetModules();
      vi.doMock("@/lib/db", () => ({
        db: {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => [], // category not found
              }),
            }),
          }),
        },
      }));

      const { updateCategory, deleteCategory } = await import("@/services/admin/categories-service");
      await expect(updateCategory("cat-1", { name: "" })).rejects.toMatchObject({ name: "ValidationError", status: 400 });
      await expect(updateCategory("cat-1", { name: null })).rejects.toMatchObject({ name: "ValidationError", status: 400 });
      await expect(updateCategory("cat-1", { type: "   " })).rejects.toMatchObject({ name: "ValidationError", status: 400 });
      await expect(updateCategory("cat-1", {})).rejects.toMatchObject({ name: "ValidationError", status: 400 });
      await expect(updateCategory("missing", { name: "Valid" })).rejects.toMatchObject({ name: "NotFoundError", status: 404 });
      await expect(deleteCategory("missing")).rejects.toMatchObject({ name: "NotFoundError", status: 404 });
    });

    it("restores a soft-deleted product type code cleanly instead of rejecting as duplicate", async () => {
      vi.resetModules();
      let updatedValues: Record<string, unknown> | null = null;
      let restored = false;

      vi.doMock("@/lib/db", () => ({
        db: {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => [
                  restored
                    ? { id: "pt-1", code: "bundle", label: "Bundle V2", label_en: null, description: null, deleted_at: null, is_active: true, sort_order: 5 }
                    : { id: "pt-1", code: "bundle", label: "Bundle V1", deleted_at: new Date("2026-01-01T00:00:00Z"), is_active: false },
                ],
              }),
            }),
          }),
          update: () => ({
            set: (vals: Record<string, unknown>) => ({
              where: async () => {
                updatedValues = vals;
                restored = true;
              },
            }),
          }),
        },
      }));

      const { createProductType } = await import("@/services/admin/product-type-service");
      const result = await createProductType({ code: "bundle", label: "Bundle V2", sort_order: 5 });
      expect(updatedValues).toMatchObject({ label: "Bundle V2", deleted_at: null, is_active: true });
      expect(result.deleted_at).toBeNull();
    });

    it("PUT /api/admin/product-types/[id] clears label_en and description to null instead of string 'null'", async () => {
      vi.resetModules();
      const updateMock = vi.fn().mockResolvedValue({ id: "pt-1", label: "Bundle", label_en: null, description: null });

      vi.doMock("@/services/auth/auth-middleware", async () => {
        const { errorResponse } = await vi.importActual<typeof import("@/services/auth/auth-middleware")>(
          "@/services/auth/auth-middleware",
        );
        return {
          requireStaffRole: vi.fn().mockResolvedValue(undefined),
          errorResponse,
        };
      });
      vi.doMock("@/services/admin/product-type-service", () => ({
        updateProductType: updateMock,
        deleteProductType: vi.fn(),
      }));

      const { PUT } = await import("@/app/api/admin/product-types/[id]/route");
      const res = await PUT(
        new Request("http://localhost/api/admin/product-types/pt-1", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ label: "Bundle", label_en: null, description: null }),
        }) as never,
        { params: Promise.resolve({ id: "pt-1" }) },
      );
      expect(res.status).toBe(200);
      expect(updateMock).toHaveBeenCalledWith(
        "pt-1",
        expect.objectContaining({ label: "Bundle", label_en: null, description: null }),
      );
    });
  });

  // -------------------------------------------------------------------------
  // [P2 #14] validator.ts Array.isArray(envelope.records) & imports page
  // -------------------------------------------------------------------------
  describe("Item 14: validator Array.isArray guard and imports page excel filter", () => {
    it("guards non-array envelope.records across all validators without throwing", async () => {
      const badEnvelope = { source: "shopify", source_store: "s", records: null } as never;
      expect(validateProducts(badEnvelope)[0]?.field).toBe("records");
      expect(validateCustomers(badEnvelope)[0]?.field).toBe("records");
      expect(validateOrders(badEnvelope)[0]?.field).toBe("records");
      expect((await validateOrdersWithReferences(badEnvelope))[0]?.field).toBe("records");
      expect(validateDiscounts(badEnvelope)[0]?.field).toBe("records");
      expect(validateRedirects(badEnvelope)[0]?.field).toBe("records");
    });

    it("includes excel source filter and !res.ok handling in /admin/imports", () => {
      const importsSrc = readFileSync(resolve(process.cwd(), "src/app/admin/imports/page.tsx"), "utf8");
      expect(importsSrc).toContain('"excel"');
      const filterSelectIdx = importsSrc.indexOf("全部来源");
      expect(filterSelectIdx).toBeGreaterThan(-1);
      expect(importsSrc.slice(filterSelectIdx, filterSelectIdx + 300)).toContain("IMPORT_SOURCES");
      expect(importsSrc).toContain("if (!res.ok)");
    });
  });
});
