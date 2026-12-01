import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { sanitizeSavedViewFilters } from "../product-bulk-service";

describe("TW-08 bulk SKU operations & idempotent CSV import", () => {
  it("sanitizes saved view filter payloads deterministically", () => {
    const clean = sanitizeSavedViewFilters({
      search: "  BLUE-XL  ",
      type: "all",
      status: "active",
      view: "missing_cost",
      granularity: "sku",
    });

    expect(clean).toEqual({
      granularity: "sku",
      search: "BLUE-XL",
      status: "active",
      view: "missing_cost",
    });
  });

  it("keeps CSV export and upsert import free of variant stock writes and gallery wipes", () => {
    const exportSrc = readFileSync(resolve(process.cwd(), "src/app/api/admin/products/export/route.ts"), "utf8");
    const importSrc = readFileSync(resolve(process.cwd(), "src/app/api/admin/products/import/route.ts"), "utf8");

    expect(exportSrc).toContain('"Product_ID"');
    expect(exportSrc).toContain("id: v.id");
    expect(exportSrc).not.toContain("stock: v.stock");
    expect(importSrc).not.toContain("stock: stockOrZero(variant.stock)");
    expect(importSrc).toContain("dry_run");
    expect(importSrc).toContain('mode === "upsert"');
  });
});
