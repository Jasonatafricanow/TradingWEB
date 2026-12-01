import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createPosPurchaseOrder } from "../pos-purchase-service";
import { MANAGER_DEFAULT_SECTIONS, managerMayUse, normalizeManagerGrant } from "@/lib/admin-sections";

describe("TW-02 suppliers directory, permissions and PO guard", () => {
  it("defines idempotent supplier backfill without silent name merging in migration 0042", () => {
    const sql = readFileSync(resolve(process.cwd(), "drizzle/0042_suppliers_and_legacy_mapping.sql"), "utf8");
    const journal = JSON.parse(readFileSync(resolve(process.cwd(), "drizzle/meta/_journal.json"), "utf8"));

    expect(sql).toContain("CREATE TABLE IF NOT EXISTS `suppliers`");
    expect(sql).toContain("UNIQUE KEY `suppliers_source_warehouse_unique` (`source_warehouse_id`)");
    expect(sql).toContain("WHERE w.type = 'supplier'");
    expect(sql).toContain("AND NOT EXISTS");
    expect(sql).toContain("s.source_warehouse_id = w.id");
    expect(journal.entries.some((e: { tag: string }) => e.tag === "0042_suppliers_and_legacy_mapping")).toBe(true);
  });

  it("maps /api/admin/suppliers to the grantable suppliers section", () => {
    const grant = normalizeManagerGrant({ sections: [...MANAGER_DEFAULT_SECTIONS, "suppliers"] });
    expect(managerMayUse(grant, "/api/admin/suppliers")).toBe(true);
    expect(managerMayUse(grant, "/api/admin/suppliers/legacy-match")).toBe(true);
  });

  it("blocks creating a new PO for an inactive supplier_id", async () => {
    const tx = { tx: true };
    const deps = {
      transaction: vi.fn(async (work) => work(tx)),
      runIdempotent: vi.fn(async (_input, work) => work()),
      getStoreLocation: vi.fn().mockResolvedValue({ storeId: "store-1", warehouseId: "wh-1", active: true }),
      validateActiveSupplier: vi.fn().mockResolvedValue({ id: "sup-1", name: "甲公司", active: false }),
      validateProductVariant: vi.fn().mockResolvedValue({ productTitle: "Shirt", variantTitle: null, sku: "SKU-1" }),
      listOrders: vi.fn(),
      insertOrder: vi.fn(),
      insertItems: vi.fn(),
      lockOrder: vi.fn(),
      lockItems: vi.fn(),
      lockInventory: vi.fn(),
      insertInventory: vi.fn(),
      updateInventory: vi.fn(),
      insertInventoryTransaction: vi.fn(),
      markItemsReceived: vi.fn(),
      markOrderReceived: vi.fn(),
      consumeApprovalToken: vi.fn(),
      enqueueAuditEvent: vi.fn(),
      newId: vi.fn().mockReturnValue("po-1"),
      newNumber: vi.fn().mockReturnValue("PO-1"),
      now: vi.fn().mockReturnValue(new Date()),
    };

    const operator = {
      accountUserId: "u1",
      staffId: "s1",
      storeId: "store-1",
      deviceId: "d1",
      permissions: ["purchase_order_create"],
    };

    await expect(
      createPosPurchaseOrder(
        {
          idempotency_key: "po-inactive-sup",
          store_id: "store-1",
          location_id: "wh-1",
          supplier: "甲公司",
          supplier_id: "sup-1",
          items: [{ product_id: "p1", variant_id: null, ordered_qty: 2, unit_cost: "10.00" }],
          operator,
        },
        deps as never,
      ),
    ).rejects.toMatchObject({ code: "SUPPLIER_INACTIVE", status: 409 });

    expect(deps.insertOrder).not.toHaveBeenCalled();
  });
});
