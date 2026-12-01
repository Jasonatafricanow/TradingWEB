import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildTaskDedupeKey } from "../task-service";

describe("TW-10 dashboard consistency & assignable task queue", () => {
  it("builds deterministic dedupe keys per operational source", () => {
    expect(
      buildTaskDedupeKey({
        task_type: "low_stock",
        source_type: "inventory",
        source_id: "inv-123",
      }),
    ).toBe("low_stock:inventory:inv-123");

    expect(
      buildTaskDedupeKey({
        task_type: "receipt_variance",
        source_type: "purchase_receipt",
        source_id: "rec-456",
        dedupe_suffix: "inv-789",
      }),
    ).toBe("receipt_variance:purchase_receipt:rec-456:inv-789");
  });

  it("aligns dashboard drilldown metrics with failed import sessions and low stock filter", () => {
    const dashSrc = readFileSync(resolve(process.cwd(), "src/services/admin/dashboard-service.ts"), "utf8");
    const dashPage = readFileSync(resolve(process.cwd(), "src/app/admin/page.tsx"), "utf8");

    expect(dashSrc).toContain("FROM import_sessions WHERE status = 'failed'");
    expect(dashPage).toContain("/admin/inventory?view=low_stock");
    expect(dashPage).toContain("/admin/tasks");
    expect(dashPage).toContain("/admin/purchase-orders?view=overdue");
  });
});
