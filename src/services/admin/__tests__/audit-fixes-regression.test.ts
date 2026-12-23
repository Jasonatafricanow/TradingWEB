import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it, vi } from "vitest";
import {
  mapCatalogViewForQuery,
  parseAdminProductsUrlParams,
} from "@/app/admin/products/product-editor-state";

const { mockExecute, mockDbSelectLimit } = vi.hoisted(() => ({
  mockExecute: vi.fn(),
  mockDbSelectLimit: vi.fn(),
}));

vi.mock("@/config/constants", () => ({
  IS_DEMO_MODE: false,
}));

vi.mock("@/lib/db", () => ({
  db: {
    $client: {
      execute: mockExecute,
    },
    select: () => ({
      from: () => ({
        where: () => ({
          limit: mockDbSelectLimit,
        }),
      }),
    }),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: mockDbSelectLimit,
              for: () => ({ limit: mockDbSelectLimit }),
            }),
          }),
        }),
        update: () => ({ set: () => ({ where: async () => undefined }) }),
        insert: () => ({ values: async () => undefined }),
        delete: () => ({ where: async () => undefined }),
      }),
  },
}));

import {
  deleteSupplierSkuQuote,
  updateSupplierSkuStatusOrPreferred,
} from "../supplier-sourcing-service";
import { setLowStockThreshold } from "../inventory-service";
import { listActiveProducts } from "@/services/products/product-service";

describe("Audit fixes regression coverage", () => {
  it("parses all 0042-0050 migrations through Drizzle migrator with collation and idempotency guards", () => {
    const migrations = readMigrationFiles({
      migrationsFolder: resolve(process.cwd(), "drizzle"),
    });
    expect(migrations.length).toBeGreaterThanOrEqual(49);

    for (const file of [
      "0042_suppliers_and_legacy_mapping.sql",
      "0043_inventory_tx_location_idempotency.sql",
      "0044_supplier_products.sql",
      "0045_web_purchase_orders.sql",
      "0046_purchase_order_receipts.sql",
      "0048_product_publish_workflow.sql",
      "0050_supplier_invoices.sql",
    ]) {
      const sql = readFileSync(resolve(process.cwd(), "drizzle", file), "utf8");
      const chunks = sql.split("--> statement-breakpoint").map((s) => s.trim());
      expect(chunks.every(Boolean)).toBe(true);
      expect(sql).toContain("information_schema.");
    }

    for (const fkFile of [
      "0042_suppliers_and_legacy_mapping.sql",
      "0044_supplier_products.sql",
      "0045_web_purchase_orders.sql",
      "0046_purchase_order_receipts.sql",
      "0050_supplier_invoices.sql",
    ]) {
      const sql = readFileSync(resolve(process.cwd(), "drizzle", fkFile), "utf8");
      expect(sql).toContain("COLLATION_NAME");
      expect(sql).toContain("TABLE_CONSTRAINTS");
    }
  });

  it("removes unauthenticated raw export anchor tags and bare admin fetches from updated admin pages", () => {
    const poList = readFileSync(resolve(process.cwd(), "src/app/admin/purchase-orders/page.tsx"), "utf8");
    const poDetail = readFileSync(resolve(process.cwd(), "src/app/admin/purchase-orders/[id]/page.tsx"), "utf8");
    const supDetail = readFileSync(resolve(process.cwd(), "src/app/admin/suppliers/[id]/page.tsx"), "utf8");
    const warehousesPage = readFileSync(resolve(process.cwd(), "src/app/admin/warehouses/page.tsx"), "utf8");

    for (const src of [poList, poDetail, supDetail]) {
      expect(src).not.toMatch(/<a[^>]+href=[^>]*\/api\/admin\//);
      expect(src).toContain("downloadAuthenticatedFile");
    }
    expect(warehousesPage).not.toMatch(/\bfetch\s*\(\s*[`'"]\/api\/admin/);
  });

  it("maps SKU out_of_stock consistently and parses all admin products URL filters", () => {
    expect(mapCatalogViewForQuery("sku", "out_of_stock")).toBe("variant_out_of_stock");
    expect(mapCatalogViewForQuery("product", "out_of_stock")).toBe("out_of_stock");
    expect(mapCatalogViewForQuery("sku", "missing_cost")).toBe("missing_cost");

    expect(
      parseAdminProductsUrlParams(
        "view=missing_cost&search=BLUE-XL&granularity=sku&type=physical&status=inactive&edit=prod-42",
      ),
    ).toEqual({
      view: "missing_cost",
      search: "BLUE-XL",
      granularity: "sku",
      type: "physical",
      status: "inactive",
      edit: "prod-42",
    });
  });

  it("enforces supplier ownership on supplier SKU PATCH/DELETE operations", async () => {
    mockDbSelectLimit.mockResolvedValueOnce([{ id: "quote-1", supplier_id: "sup-owner" }]);
    await expect(
      updateSupplierSkuStatusOrPreferred("quote-1", { is_preferred: true }, {}, "sup-other"),
    ).rejects.toThrow("Supplier SKU quote not found");

    mockDbSelectLimit.mockResolvedValueOnce([{ id: "quote-1", supplier_id: "sup-owner" }]);
    await expect(
      deleteSupplierSkuQuote("quote-1", {}, "sup-other"),
    ).rejects.toThrow("Supplier SKU quote not found");
  });

  it("validates non-negative integer low-stock thresholds", async () => {
    await expect(setLowStockThreshold("inv-1", -1, "staff-1")).rejects.toThrow();
    await expect(setLowStockThreshold("inv-1", 1.5, "staff-1")).rejects.toThrow();
  });

  it("filters storefront listActiveProducts by published publish_status consistently", async () => {
    mockExecute
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ total: 0 }]]);

    await listActiveProducts({ limit: 10 });
    const firstQuery = String(mockExecute.mock.calls[0]?.[0] || "");
    expect(firstQuery).toContain("p.status = ?");
    expect(firstQuery).toContain("publish_status");
    expect(firstQuery).toContain("'published'");

    const recSrc = readFileSync(
      resolve(process.cwd(), "src/services/recommendation-service.ts"),
      "utf8",
    );
    expect(recSrc).toContain("products.publish_status, 'published'");
  });

  it("ensures every /api/admin call in admin UI uses Bearer auth and admin routes use structured error responses", () => {
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
      }
      return out;
    };

    for (const file of walk(resolve(process.cwd(), "src/app/admin"))) {
      const src = readFileSync(file, "utf8");
      const rawAdminFetches = src.match(/\bfetch\s*\(\s*[`'"]\/api\/admin/g) || [];
      if (rawAdminFetches.length > 0) {
        // Only direct FormData uploads with explicit Authorization Bearer header may bypass apiFetch.
        expect(src).toContain("Authorization");
      }
    }

    const exportPage = readFileSync(
      resolve(process.cwd(), "src/app/admin/products/export/page.tsx"),
      "utf8",
    );
    expect(exportPage).toContain("downloadAuthenticatedFile");

    for (const file of walk(resolve(process.cwd(), "src/app/api/admin"))) {
      if (!file.endsWith("route.ts")) continue;
      const src = readFileSync(file, "utf8");
      expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{[\s\S]{0,120}status:\s*500/);
    }
  });

  it("keeps task deep links, staff controls, refund dialog, and archive redirect wired", () => {
    const taskSrc = readFileSync(
      resolve(process.cwd(), "src/services/admin/task-service.ts"),
      "utf8",
    );
    expect(taskSrc).toContain("/admin/products?edit=${encodeURIComponent(id)}");

    const staffPage = readFileSync(
      resolve(process.cwd(), "src/app/admin/staff/page.tsx"),
      "utf8",
    );
    expect(staffPage).toContain('method: "DELETE"');
    expect(staffPage).toContain("value={editEmail} disabled");

    const refundsPage = readFileSync(
      resolve(process.cwd(), "src/app/admin/refunds/page.tsx"),
      "utf8",
    );
    expect(refundsPage).toContain("open={createOpen}");

    const posHealth = readFileSync(
      resolve(process.cwd(), "src/app/admin/pos/health/page.tsx"),
      "utf8",
    );
    expect(posHealth).toContain('localStorage.setItem("pos_store_id"');

    const productsEditDialog = readFileSync(
      resolve(process.cwd(), "src/app/admin/products/_components/ProductEditDialog.tsx"),
      "utf8",
    );
    expect(productsEditDialog).toContain("archiveRedirectTo");
    expect(productsEditDialog).toContain("products.lifecycle_");
  });
});
