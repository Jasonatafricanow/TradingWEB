import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_FORM,
  buildProductSaveRequest,
} from "@/app/admin/products/product-editor-state";

describe("TW-04 location inventory, atomic ledger & migration 0043", () => {
  it("defines location and unique idempotency columns on inventory_transactions in migration 0043", () => {
    const sql = readFileSync(
      resolve(process.cwd(), "drizzle/0043_inventory_tx_location_idempotency.sql"),
      "utf8",
    );
    const journal = JSON.parse(readFileSync(resolve(process.cwd(), "drizzle/meta/_journal.json"), "utf8"));

    expect(sql).toContain("ADD COLUMN `inventory_id`");
    expect(sql).toContain("ADD COLUMN `store_id`");
    expect(sql).toContain("ADD COLUMN `warehouse_id`");
    expect(sql).toContain("ADD COLUMN `idempotency_key`");
    expect(sql).toContain("CREATE UNIQUE INDEX `inv_tx_idempotency_unique` ON `inventory_transactions` (`idempotency_key`)");
    expect(journal.entries.some((e: { tag: string }) => e.tag === "0043_inventory_tx_location_idempotency")).toBe(true);
  });

  it("includes stock_adjustments in product save request even when only stock changes", () => {
    const base = { ...DEFAULT_FORM, title: "Work Shirt", price: "10.00", category_id: "cat-1" };
    const plan = buildProductSaveRequest({
      initialForm: base,
      currentForm: base,
      variantsLoadState: "loaded",
      initialVariants: [],
      initialHasVariants: false,
      currentVariants: [],
      currentHasVariants: false,
      imagesLoadState: "loaded",
      initialImages: [],
      currentImages: [],
      stockAdjustments: [
        {
          warehouse_id: "wh-east",
          variant_id: null,
          target_stock: 15,
          note: "Counted 15",
          idempotency_key: "idem-1",
        },
      ],
    });

    expect(plan.hasProductOrVariantSave).toBe(true);
    expect(plan.productBody.stock_adjustments).toEqual([
      {
        warehouse_id: "wh-east",
        variant_id: null,
        target_stock: 15,
        note: "Counted 15",
        idempotency_key: "idem-1",
      },
    ]);
  });

  it("combines price edit expected_fields with location stock_adjustments cleanly", () => {
    const initialForm = { ...DEFAULT_FORM, title: "Work Shirt", price: "10.00", category_id: "cat-1" };
    const currentForm = { ...initialForm, price: "12.00" };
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
      stockAdjustments: [
        { warehouse_id: "wh-east", target_stock: 15, idempotency_key: "idem-2" },
      ],
    });

    expect(plan.productBody).toEqual({
      price: "12.00",
      expected_fields: { price: "10.00" },
      stock_adjustments: [{ warehouse_id: "wh-east", target_stock: 15, idempotency_key: "idem-2" }],
    });
  });
});
