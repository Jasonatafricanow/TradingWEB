import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FORM,
  buildProductSaveRequest,
  extractProductConflict,
  productToFormData,
} from "@/app/admin/products/product-editor-state";

describe("TW-01 product editor preservation & concurrency state", () => {
  it("preserves unloaded variants and images when loading failed and only title is edited", () => {
    const initialForm = productToFormData({
      id: "prod-1",
      title: "Original Shirt",
      price: "10.00",
      category_id: "cat-1",
      type: "physical",
      status: "active",
    });
    const currentForm = { ...initialForm, title: "Renamed Shirt" };

    const plan = buildProductSaveRequest({
      initialForm,
      currentForm,
      variantsLoadState: "error",
      initialVariants: [],
      initialHasVariants: false,
      currentVariants: [],
      currentHasVariants: false,
      imagesLoadState: "error",
      initialImages: [],
      currentImages: [],
    });

    expect(plan.hasProductOrVariantSave).toBe(true);
    expect(plan.imagesSaveNeeded).toBe(false);
    expect(plan.productBody).toEqual({
      title: "Renamed Shirt",
      expected_fields: { title: "Original Shirt" },
    });
    expect("variants" in plan.productBody).toBe(false);
    expect("price" in plan.productBody).toBe(false);
  });

  it("allows explicit deletion of variants and images once sections are loaded", () => {
    const initialForm = { ...DEFAULT_FORM, title: "Shirt", price: "10.00", category_id: "cat-1" };
    const existingVariant = {
      id: "var-1",
      title: "Blue XL",
      sku: "BLUE-XL",
      barcode: "",
      price: "10.00",
      compare_at_price: "",
      cost: "",
      stock: "5",
      weight: "",
      weight_unit: "kg",
      option1: "Blue",
      option2: "XL",
      option3: "",
      is_default: true,
      image: "",
    };
    const existingImage = {
      id: "img-1",
      src: "/uploads/shirt.png",
      original_url: "/uploads/shirt.png",
      alt: "Shirt",
      variant_id: "",
      position: 1,
      mirror_status: "skipped",
    };

    const plan = buildProductSaveRequest({
      initialForm,
      currentForm: initialForm,
      variantsLoadState: "loaded",
      initialVariants: [existingVariant],
      initialHasVariants: true,
      currentVariants: [],
      currentHasVariants: false,
      imagesLoadState: "loaded",
      initialImages: [existingImage],
      currentImages: [],
    });

    expect(plan.hasProductOrVariantSave).toBe(true);
    expect(plan.imagesSaveNeeded).toBe(true);
    expect(plan.productBody.variants).toEqual([]);
    expect(plan.productBody.expected_variants).toEqual([
      { id: "var-1", title: "Blue XL", price: "10.00" },
    ]);
  });

  it("sends only the changed title so concurrent price edit by teammate is preserved", () => {
    const initialForm = productToFormData({
      title: "Shirt",
      price: "10.00",
      category_id: "cat-1",
      type: "physical",
      status: "active",
    });
    const currentForm = { ...initialForm, title: "Shirt V2" };

    const plan = buildProductSaveRequest({
      initialForm,
      currentForm,
      variantsLoadState: "loaded",
      initialVariants: [],
      initialHasVariants: false,
      currentVariants: [],
      currentHasVariants: false,
      imagesLoadState: "loaded",
      initialImages: [],
      currentImages: [],
    });

    expect(plan.productBody).toEqual({
      title: "Shirt V2",
      expected_fields: { title: "Shirt" },
    });
  });

  it("only retries gallery sync after product details already succeeded", () => {
    const syncedForm = { ...DEFAULT_FORM, title: "Updated Title", price: "12.00", category_id: "cat-1" };
    const newImage = {
      src: "/uploads/new.png",
      original_url: "/uploads/new.png",
      alt: "New",
      variant_id: "",
      position: 1,
      mirror_status: "skipped",
    };

    const retryPlan = buildProductSaveRequest({
      initialForm: syncedForm,
      currentForm: syncedForm,
      variantsLoadState: "loaded",
      initialVariants: [],
      initialHasVariants: false,
      currentVariants: [],
      currentHasVariants: false,
      imagesLoadState: "loaded",
      initialImages: [],
      currentImages: [newImage],
    });

    expect(retryPlan.hasProductOrVariantSave).toBe(false);
    expect(retryPlan.imagesSaveNeeded).toBe(true);
  });

  it("extracts structured 409 PRODUCT_CONFLICT payload", () => {
    const parsed = extractProductConflict({
      error: {
        code: "PRODUCT_CONFLICT",
        message: "conflict",
        details: {
          conflicts: [
            { scope: "product", field: "price", expected: "10.00", current: "12.00", proposed: "15.00" },
          ],
        },
      },
    });
    expect(parsed?.conflicts).toHaveLength(1);
    expect(parsed?.conflicts[0]).toMatchObject({ field: "price", current: "12.00", proposed: "15.00" });
  });
});

describe("TW-01 variants route error propagation", () => {
  it("returns HTTP 500 when getVariants reports an error", async () => {
    vi.resetModules();
    vi.doMock("@/services/products/product-service", () => ({
      getProductById: vi.fn().mockResolvedValue({ id: "p1", status: "active" }),
    }));
    vi.doMock("@/services/products/variant-service", () => ({
      getVariants: vi.fn().mockResolvedValue({ data: [], error: new Error("db down") }),
      bulkSaveVariants: vi.fn(),
    }));
    const { GET } = await import("@/app/api/products/[id]/variants/route");
    const response = await GET(new Request("http://localhost/api/products/p1/variants"), {
      params: Promise.resolve({ id: "p1" }),
    });
    expect(response.status).toBe(500);
    const json = await response.json();
    expect(json.error).toBeTruthy();
  });
});
