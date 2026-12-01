import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("TW-07 batch purchase receipts, migration 0046 & schema wiring", () => {
  it("creates pos_purchase_receipts and receipt items tables with rejected_qty checks in migration 0046", () => {
    const sql = readFileSync(resolve(process.cwd(), "drizzle/0046_purchase_order_receipts.sql"), "utf8");
    const journal = JSON.parse(readFileSync(resolve(process.cwd(), "drizzle/meta/_journal.json"), "utf8"));

    expect(sql).toContain("ADD COLUMN `rejected_qty`");
    expect(sql).toContain("pos_purchase_order_items_total_qty_check");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS `pos_purchase_receipts`");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS `pos_purchase_receipt_items`");
    expect(sql).toContain("pos_po_receipts_idempotency_unique");
    expect(journal.entries.some((e: { tag: string }) => e.tag === "0046_purchase_order_receipts")).toBe(true);
  });
});
