import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { executeMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
}));

vi.mock("@/config/constants", () => ({
  IS_DEMO_MODE: false,
}));

vi.mock("@/lib/db", () => ({
  db: {
    $client: {
      execute: executeMock,
    },
  },
}));

import { listAdminProductSkus, listAdminProducts } from "../products-service";

describe("TW-03 SKU search, variant OOS & cost fallback", () => {
  beforeEach(() => {
    executeMock.mockReset();
  });

  it("never uses SUM(pv.stock) in products-service.ts to keep inventory as single source of truth", () => {
    const src = readFileSync(resolve(process.cwd(), "src/services/admin/products-service.ts"), "utf8");
    expect(src).not.toContain("SUM(pv.stock)");
    expect(src).not.toContain("pv.stock");
  });

  it("enriches product rows with variant stock, effective variant cost range, and matched variants", async () => {
    executeMock
      .mockResolvedValueOnce([[{
        all_count: 1,
        active_count: 1,
        inactive_count: 0,
        sold_count: 0,
        needs_media_count: 0,
        needs_seo_count: 0,
        needs_pt_count: 0,
        missing_cost_count: 0,
        out_of_stock_count: 0,
        variant_out_of_stock_count: 1,
        whole_out_of_stock_count: 0,
      }]])
      .mockResolvedValueOnce([[{ total: 1 }]])
      .mockResolvedValueOnce([[{
        id: "prod-1",
        title: "Work Shirt",
        price: "120.00",
        cost_price: null,
        barcode: "MAIN-001",
        type: "physical",
        status: "active",
        category_ref_id: "cat-1",
        category_name: "Apparel",
        category_name_en: "Apparel",
        category_type: "physical",
      }]])
      .mockResolvedValueOnce([[
        { id: "var-s", product_id: "prod-1", title: "Small", sku: "SHIRT-S", barcode: "BAR-S", price: "100.00", compare_at_price: null, cost: "40.00", option1: "Small", option2: null, option3: null, position: 1, is_default: 1 },
        { id: "var-l", product_id: "prod-1", title: "Large", sku: "BLUE-XL", barcode: "BAR-L", price: "120.00", compare_at_price: null, cost: "60.00", option1: "Large", option2: null, option3: null, position: 2, is_default: 0 },
      ]])
      .mockResolvedValueOnce([[
        { product_id: "prod-1", variant_id: "var-s", total_stock: 0 },
        { product_id: "prod-1", variant_id: "var-l", total_stock: 8 },
      ]]);

    const res = await listAdminProducts({ search: "BLUE-XL" });

    expect(res.error).toBeNull();
    expect(res.granularity).toBe("product");
    expect(res.total).toBe(1);
    const item = res.data[0] as Record<string, unknown>;
    expect(item.total_stock).toBe(8);
    expect(item.out_of_stock_variant_count).toBe(1);
    expect(item.missing_cost_variant_count).toBe(0);
    expect(item.effective_cost_min).toBe(40);
    expect(item.effective_cost_max).toBe(60);
    expect(item.margin_min).toBe(50);
    expect(item.margin_max).toBe(60);
    expect((item.matched_variants as Array<{ sku: string }>).map((v) => v.sku)).toEqual(["BLUE-XL"]);
  });

  it("queries paginated SKU granularity rows and computes per-SKU margin and stock", async () => {
    executeMock
      .mockResolvedValueOnce([[{
        all_count: 25,
        active_count: 25,
        inactive_count: 0,
        sold_count: 0,
        needs_media_count: 0,
        needs_seo_count: 0,
        needs_pt_count: 0,
        missing_cost_count: 0,
        out_of_stock_count: 1,
        variant_out_of_stock_count: 1,
        whole_out_of_stock_count: 0,
      }]])
      .mockResolvedValueOnce([[{ total: 25 }]])
      .mockResolvedValueOnce([[{
        id: "prod-21",
        title: "Work Shirt #21",
        price: "120.00",
        cost_price: null,
        barcode: "MAIN-021",
        type: "physical",
        status: "active",
        category_ref_id: "cat-1",
        category_name: "Apparel",
        category_name_en: "Apparel",
        category_type: "physical",
        variant_id: "var-21",
        variant_title: "Blue XL",
        variant_sku: "BLUE-XL",
        variant_barcode: "VAR-BAR-21",
        variant_price: "120.00",
        variant_compare_at_price: null,
        variant_cost: "60.00",
        variant_option1: "Blue XL",
        variant_option2: null,
        variant_option3: null,
        variant_position: 1,
        variant_is_default: 1,
        variant_image: null,
        sku_stock: 0,
        whole_product_stock: 8,
        effective_cost: "60.00",
      }]]);

    const res = await listAdminProductSkus({ page: 2, pageSize: 20, view: "variant_out_of_stock" });

    expect(res.error).toBeNull();
    expect(res.granularity).toBe("sku");
    expect(res.total).toBe(25);
    expect(res.page).toBe(2);
    const skuRow = res.data[0] as Record<string, unknown>;
    expect(skuRow.id).toBe("var-21");
    expect(skuRow.product_id).toBe("prod-21");
    expect(skuRow.variant_id).toBe("var-21");
    expect(skuRow.sku).toBe("BLUE-XL");
    expect(skuRow.stock).toBe(0);
    expect(skuRow.whole_product_stock).toBe(8);
    expect(skuRow.cost).toBe(60);
    expect(skuRow.margin_percent).toBe(50);

    const dataCallParams = executeMock.mock.calls[2][1] as string[];
    expect(dataCallParams.slice(-2)).toEqual(["20", "20"]);
  });
});
