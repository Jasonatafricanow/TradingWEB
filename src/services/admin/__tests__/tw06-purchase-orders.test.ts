import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MANAGER_DEFAULT_SECTIONS, managerMayUse, normalizeManagerGrant } from "@/lib/admin-sections";

describe("TW-06 web purchase orders, migration 0045 & RBAC wiring", () => {
  it("extends pos_purchase_orders and items in migration 0045 while preserving Task 11 constraints", () => {
    const sql = readFileSync(resolve(process.cwd(), "drizzle/0045_web_purchase_orders.sql"), "utf8");
    const journal = JSON.parse(readFileSync(resolve(process.cwd(), "drizzle/meta/_journal.json"), "utf8"));
    const schema = readFileSync(resolve(process.cwd(), "src/storage/database/shared/schema.ts"), "utf8");

    expect(sql).toContain("'draft'");
    expect(sql).toContain("'partially_received'");
    expect(sql).toContain("expected_arrival_at");
    expect(sql).toContain("pack_size");
    expect(sql).toContain("purchase_qty");
    expect(schema).toContain('check("pos_purchase_orders_status_check"');
    expect(journal.entries.some((e: { tag: string }) => e.tag === "0045_web_purchase_orders")).toBe(true);
  });

  it("maps /api/admin/purchase-orders to grantable purchase-orders section", () => {
    const grant = normalizeManagerGrant({ sections: [...MANAGER_DEFAULT_SECTIONS, "purchase-orders"] });
    expect(managerMayUse(grant, "/api/admin/purchase-orders")).toBe(true);
    expect(managerMayUse(grant, "/api/admin/purchase-orders/export")).toBe(true);
  });
});
