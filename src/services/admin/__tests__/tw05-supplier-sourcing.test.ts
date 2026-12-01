import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildPoDraftPresetFromQuote,
  computeBaseUnitPrice,
} from "@/services/admin/supplier-sourcing-service";

describe("TW-05 supplier sourcing, pack normalization & migration 0044", () => {
  it("registers supplier_products schema in migration 0044 and journal", () => {
    const sql = readFileSync(resolve(process.cwd(), "drizzle/0044_supplier_products.sql"), "utf8");
    const journal = JSON.parse(readFileSync(resolve(process.cwd(), "drizzle/meta/_journal.json"), "utf8"));
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS `supplier_products`");
    expect(sql).toContain("`pack_size` int NOT NULL DEFAULT '1'");
    expect(sql).toContain("`unit_price` decimal(12,2) NOT NULL");
    expect(journal.entries.some((e: { tag: string }) => e.tag === "0044_supplier_products")).toBe(true);
  });

  it("normalizes box pricing to base unit price and produces PO line snapshot", () => {
    expect(computeBaseUnitPrice("1200.00", 12)).toBe(100);
    expect(computeBaseUnitPrice("108.00", 1)).toBe(108);

    const preset = buildPoDraftPresetFromQuote(
      {
        id: "q-1",
        supplier_id: "sup-a",
        supplier_name: "Supplier A",
        product_id: "prod-1",
        variant_id: "var-1",
        supplier_sku: "SUPA-BLUE-XL",
        purchase_unit: "box",
        pack_size: 12,
        moq: 2,
        unit_price: "1200.00",
        currency: "MZN",
      },
      2,
    );

    expect(preset.ordered_qty).toBe(24);
    expect(preset.unit_cost).toBe("100.00");
    expect(preset.line_total).toBe("2400.00");
    expect(preset.below_moq).toBe(false);
    expect(preset.purchase_unit).toBe("box");
    expect(preset.pack_size).toBe(12);
    expect(preset.currency).toBe("MZN");
  });
});
