import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { API_MESSAGES } from "@/lib/api-messages";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/errors";

const routeState = vi.hoisted(() => ({
  user: { id: "u-op-a", email: "opa@example.com", role: "operator", staffId: "st-op-a" } as {
    id: string;
    email: string;
    role: string;
    staffId?: string;
  },
  staffStoreId: "store-a" as string | null,
  warehouseOwners: new Map<string, string | null>([
    ["wh-a", "store-a"],
    ["wh-b", "store-b"],
  ]),
  auditLookupRow: null as Record<string, unknown> | null,
  quoteRow: {
    id: "quote-2030",
    supplier_id: "sup-1",
    product_id: "prod-1",
    variant_id: null,
    supplier_sku: "SUP-2030",
    purchase_unit: "box",
    pack_size: 12,
    moq: 1,
    unit_price: "1200.00",
    currency: "MZN",
    effective_from: new Date("2030-01-01T00:00:00Z"),
    is_active: true,
    is_preferred: true,
  } as Record<string, unknown> | null,
  taskSpies: {
    listAdminTasks: vi.fn(async () => ({
      data: [],
      total: 0,
      page: 1,
      pageSize: 50,
      counts: { open: 0, in_progress: 0, resolved: 0 },
      staff_options: [],
    })),
    syncOpenAdminTasks: vi.fn(async () => undefined),
    updateAdminTask: vi.fn(async () => ({ id: "task-1" })),
    createDraftPoFromLowStockTask: vi.fn(async () => ({ purchase_order: { id: "po-1", number: "PO-1" } })),
  },
  inventorySpies: {
    listInventory: vi.fn(async () => ({ data: [], error: null })),
    listTransactions: vi.fn(async () => ({ data: [], error: null })),
    stockIn: vi.fn(async () => ({ id: "inv-1" })),
    stockOut: vi.fn(async () => ({ id: "inv-1" })),
    adjustStock: vi.fn(async () => ({ id: "inv-1" })),
    setLowStockThreshold: vi.fn(async () => ({ id: "inv-1" })),
  },
}));

vi.mock("@/config/constants", async () => {
  const actual = await vi.importActual<typeof import("@/config/constants")>("@/config/constants");
  return {
    ...actual,
    IS_DEMO_MODE: false,
  };
});

vi.mock("@/lib/db", () => ({
  db: {
    $client: {
      execute: vi.fn(async (sqlText: string, params: unknown[] = []) => {
        if (sqlText.includes("SELECT store_id FROM staff")) {
          return [[{ store_id: routeState.staffStoreId }]];
        }
        if (sqlText.includes("SELECT id FROM stores WHERE warehouse_id = ?")) {
          const whId = String(params[0] ?? "");
          const owner = routeState.warehouseOwners.get(whId);
          return [owner ? [{ id: owner }] : []];
        }
        if (
          sqlText.includes("FROM pos_purchase_orders WHERE id = ?") ||
          sqlText.includes("FROM orders WHERE id = ?") ||
          sqlText.includes("FROM admin_tasks WHERE id = ?") ||
          sqlText.includes("FROM inventory WHERE id = ?")
        ) {
          return [routeState.auditLookupRow ? [routeState.auditLookupRow] : []];
        }
        if (sqlText.includes("SELECT COUNT(*) AS total FROM audit_logs")) {
          return [[{ total: 0 }]];
        }
        return [[]];
      }),
    },
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({
          limit: async () => (routeState.quoteRow ? [routeState.quoteRow] : []),
        }),
      }),
    })),
  },
}));

vi.mock("@/services/auth/auth-middleware", async () => {
  const actual = await vi.importActual<typeof import("@/services/auth/auth-middleware")>(
    "@/services/auth/auth-middleware",
  );
  return {
    ...actual,
    requireUser: vi.fn(async () => routeState.user),
    requireStaffRole: vi.fn(async () => undefined),
  };
});

vi.mock("@/services/admin/task-service", async () => {
  const actual = await vi.importActual<typeof import("@/services/admin/task-service")>(
    "@/services/admin/task-service",
  );
  return {
    ...actual,
    listAdminTasks: routeState.taskSpies.listAdminTasks,
    syncOpenAdminTasks: routeState.taskSpies.syncOpenAdminTasks,
    updateAdminTask: routeState.taskSpies.updateAdminTask,
    createDraftPoFromLowStockTask: routeState.taskSpies.createDraftPoFromLowStockTask,
  };
});

vi.mock("@/services/admin/inventory-service", async () => {
  const actual = await vi.importActual<typeof import("@/services/admin/inventory-service")>(
    "@/services/admin/inventory-service",
  );
  return {
    ...actual,
    listInventory: routeState.inventorySpies.listInventory,
    listTransactions: routeState.inventorySpies.listTransactions,
    stockIn: routeState.inventorySpies.stockIn,
    stockOut: routeState.inventorySpies.stockOut,
    adjustStock: routeState.inventorySpies.adjustStock,
    setLowStockThreshold: routeState.inventorySpies.setLowStockThreshold,
  };
});

import { assertInvoiceEligibleForPurchaseOrder } from "@/services/admin/supplier-invoice-service";
import {
  assertTaskStoreScope,
  selectBestEffectiveQuoteForLowStock,
} from "@/services/admin/task-service";
import { listAuditLogs } from "@/services/admin/audit-service";

describe("Audit Round 4 — invoice currency/status, task/audit/inventory store scope & SKU preset", () => {
  beforeEach(() => {
    routeState.user = { id: "u-op-a", email: "opa@example.com", role: "operator", staffId: "st-op-a" };
    routeState.staffStoreId = "store-a";
    routeState.auditLookupRow = null;
    routeState.quoteRow = {
      id: "quote-2030",
      supplier_id: "sup-1",
      product_id: "prod-1",
      variant_id: null,
      supplier_sku: "SUP-2030",
      purchase_unit: "box",
      pack_size: 12,
      moq: 1,
      unit_price: "1200.00",
      currency: "MZN",
      effective_from: new Date("2030-01-01T00:00:00Z"),
      is_active: true,
      is_preferred: true,
    };
    Object.values(routeState.taskSpies).forEach((fn) => fn.mockClear());
    Object.values(routeState.inventorySpies).forEach((fn) => fn.mockClear());
  });

  describe("P1 · Supplier invoice currency & PO status guards", () => {
    it("rejects recording an invoice against a draft or cancelled PO", () => {
      expect(() =>
        assertInvoiceEligibleForPurchaseOrder({ status: "draft", currency: "MZN" }, "MZN"),
      ).toThrow(ConflictError);
      expect(() =>
        assertInvoiceEligibleForPurchaseOrder({ status: "draft", currency: "MZN" }, "MZN"),
      ).toThrow(API_MESSAGES.supplierInvoicePoInvalidStatus);

      expect(() =>
        assertInvoiceEligibleForPurchaseOrder({ status: "cancelled", currency: "MZN" }, "MZN"),
      ).toThrow(ConflictError);
    });

    it("rejects mismatched currency on supplier invoice creation and allows matching or omitted currency", () => {
      expect(() =>
        assertInvoiceEligibleForPurchaseOrder({ status: "received", currency: "MZN" }, "USD"),
      ).toThrow(ValidationError);
      expect(() =>
        assertInvoiceEligibleForPurchaseOrder({ status: "received", currency: "MZN" }, "USD"),
      ).toThrow(API_MESSAGES.supplierInvoiceCurrencyMismatch);

      expect(assertInvoiceEligibleForPurchaseOrder({ status: "ordered", currency: "mzn" }, " MZN ")).toBe("MZN");
      expect(assertInvoiceEligibleForPurchaseOrder({ status: "partially_received", currency: "USD" }, null)).toBe("USD");
    });
  });

  describe("P1 · Admin task store scope & low-stock effective_from quote selection", () => {
    it("allows same-store tasks and global missing_info tasks, while blocking other-store or storeless operational tasks", () => {
      expect(() => assertTaskStoreScope({ store_id: "store-a", task_type: "low_stock" }, "store-a")).not.toThrow();
      expect(() => assertTaskStoreScope({ store_id: null, task_type: "missing_info" }, "store-a")).not.toThrow();
      expect(() => assertTaskStoreScope({ store_id: "store-b", task_type: "low_stock" }, null)).not.toThrow();

      expect(() => assertTaskStoreScope({ store_id: "store-b", task_type: "receipt_variance" }, "store-a")).toThrow(
        ForbiddenError,
      );
      expect(() => assertTaskStoreScope({ store_id: null, task_type: "low_stock" }, "store-a")).toThrow(
        ForbiddenError,
      );
    });

    it("skips future 2030 preferred quote and selects active effective 2026 quote for low-stock draft PO", () => {
      const nowMs = new Date("2026-12-02T12:00:00Z").getTime();
      const chosen = selectBestEffectiveQuoteForLowStock(
        [
          {
            id: "q-future",
            variant_id: null,
            is_active: true,
            is_preferred: true,
            effective_from: new Date("2030-01-01T00:00:00Z"),
            unit_price: "500.00",
            pack_size: 12,
          },
          {
            id: "q-inactive",
            variant_id: null,
            is_active: false,
            is_preferred: false,
            effective_from: new Date("2025-01-01T00:00:00Z"),
            unit_price: "600.00",
            pack_size: 12,
          },
          {
            id: "q-active-now",
            variant_id: null,
            is_active: true,
            is_preferred: false,
            effective_from: new Date("2026-01-01T00:00:00Z"),
            unit_price: "1200.00",
            pack_size: 12,
          },
        ],
        null,
        nowMs,
      );
      expect(chosen?.id).toBe("q-active-now");

      const noneEffective = selectBestEffectiveQuoteForLowStock(
        [
          {
            id: "q-future-only",
            variant_id: null,
            is_active: true,
            is_preferred: true,
            effective_from: new Date("2030-01-01T00:00:00Z"),
            unit_price: "500.00",
            pack_size: 12,
          },
        ],
        null,
        nowMs,
      );
      expect(noneEffective).toBeNull();
    });

    it("forwards allowedStoreId from GET/POST /api/admin/tasks and PATCH /api/admin/tasks/[id]", async () => {
      const { GET, POST } = await import("@/app/api/admin/tasks/route");
      const { PATCH } = await import("@/app/api/admin/tasks/[id]/route");

      const getRes = await GET(new NextRequest("http://localhost/api/admin/tasks?sync=0"));
      expect(getRes.status).toBe(200);
      expect(routeState.taskSpies.listAdminTasks).toHaveBeenCalledWith(
        expect.objectContaining({ allowedStoreId: "store-a" }),
      );

      const postRes = await POST(new NextRequest("http://localhost/api/admin/tasks", { method: "POST" }));
      expect(postRes.status).toBe(200);
      expect(routeState.taskSpies.listAdminTasks).toHaveBeenLastCalledWith(
        expect.objectContaining({ allowedStoreId: "store-a" }),
      );

      const patchRes = await PATCH(
        new NextRequest("http://localhost/api/admin/tasks/task-1", {
          method: "PATCH",
          body: JSON.stringify({ status: "in_progress" }),
        }),
        { params: Promise.resolve({ id: "task-1" }) },
      );
      expect(patchRes.status).toBe(200);
      expect(routeState.taskSpies.updateAdminTask).toHaveBeenCalledWith(
        "task-1",
        expect.objectContaining({ status: "in_progress" }),
        expect.objectContaining({ allowedStoreId: "store-a" }),
      );

      const poPatchRes = await PATCH(
        new NextRequest("http://localhost/api/admin/tasks/task-1", {
          method: "PATCH",
          body: JSON.stringify({ action: "create_po_draft" }),
        }),
        { params: Promise.resolve({ id: "task-1" }) },
      );
      expect(poPatchRes.status).toBe(200);
      expect(routeState.taskSpies.createDraftPoFromLowStockTask).toHaveBeenCalledWith(
        "task-1",
        expect.objectContaining({ allowedStoreId: "store-a" }),
      );
    });
  });

  describe("P1 · Audit logs & Inventory/Transactions store scope enforcement", () => {
    it("throws ForbiddenError (HTTP 403) when store-A staff query Store B PO or order audit logs", async () => {
      routeState.auditLookupRow = { store_id: "store-b" };
      await expect(
        listAuditLogs({
          entityType: "purchase_order",
          entityId: "po-store-b",
          allowedStoreId: "store-a",
        }),
      ).rejects.toThrow(ForbiddenError);

      const { GET } = await import("@/app/api/admin/audit-logs/route");
      const res = await GET(
        new NextRequest("http://localhost/api/admin/audit-logs?entity_type=order&entity_id=ord-store-b"),
      );
      expect(res.status).toBe(403);
    });

    it("enforces store scope across GET/POST/PATCH /api/admin/inventory and GET /api/admin/inventory/transactions", async () => {
      const { GET: invGet, POST: invPost, PATCH: invPatch } = await import("@/app/api/admin/inventory/route");
      const { GET: txGet } = await import("@/app/api/admin/inventory/transactions/route");

      // Cross-store store_id on GET /inventory -> 403
      const resInvStoreB = await invGet(new NextRequest("http://localhost/api/admin/inventory?store_id=store-b"));
      expect(resInvStoreB.status).toBe(403);

      // Cross-store warehouse_id on GET /inventory -> 403
      const resInvWhB = await invGet(new NextRequest("http://localhost/api/admin/inventory?warehouse_id=wh-b"));
      expect(resInvWhB.status).toBe(403);

      // Store A GET forces storeId = "store-a"
      const resInvStoreA = await invGet(new NextRequest("http://localhost/api/admin/inventory"));
      expect(resInvStoreA.status).toBe(200);
      expect(routeState.inventorySpies.listInventory).toHaveBeenCalledWith(
        expect.objectContaining({ storeId: "store-a" }),
      );

      // Store A POST on store-b -> 403
      const resPostStoreB = await invPost(
        new NextRequest("http://localhost/api/admin/inventory", {
          method: "POST",
          body: JSON.stringify({
            action: "in",
            product_id: "prod-1",
            store_id: "store-b",
            quantity: 5,
          }),
        }),
      );
      expect(resPostStoreB.status).toBe(403);

      // Store A POST on wh-a binds storeId="store-a"
      const resPostWhA = await invPost(
        new NextRequest("http://localhost/api/admin/inventory", {
          method: "POST",
          body: JSON.stringify({
            action: "in",
            product_id: "prod-1",
            warehouse_id: "wh-a",
            quantity: 5,
          }),
        }),
      );
      expect(resPostWhA.status).toBe(200);
      expect(routeState.inventorySpies.stockIn).toHaveBeenCalledWith(
        expect.objectContaining({ storeId: "store-a", warehouseId: "wh-a" }),
        5,
        undefined,
        "st-op-a",
        expect.any(Object),
      );

      // Store A PATCH passes allowedStoreId to setLowStockThreshold
      const resPatch = await invPatch(
        new NextRequest("http://localhost/api/admin/inventory", {
          method: "PATCH",
          body: JSON.stringify({ inventory_id: "inv-1", low_stock_threshold: 8 }),
        }),
      );
      expect(resPatch.status).toBe(200);
      expect(routeState.inventorySpies.setLowStockThreshold).toHaveBeenCalledWith(
        "inv-1",
        8,
        "st-op-a",
        "store-a",
      );

      // Store A GET /inventory/transactions?unattributed_only=1 -> 403
      const resTxUnattributed = await txGet(
        new NextRequest("http://localhost/api/admin/inventory/transactions?unattributed_only=1"),
      );
      expect(resTxUnattributed.status).toBe(403);

      // Store A GET /inventory/transactions forces storeId="store-a"
      const resTxOk = await txGet(new NextRequest("http://localhost/api/admin/inventory/transactions"));
      expect(resTxOk.status).toBe(200);
      expect(routeState.inventorySpies.listTransactions).toHaveBeenCalledWith(
        undefined,
        undefined,
        expect.objectContaining({ storeId: "store-a", unattributedOnly: false }),
      );
    });
  });

  describe("P2 · Supplier SKU quote preset exposes is_effective & is_active", () => {
    it("returns is_effective=false on future 2030 quote preset and is_effective=true on active current quote", async () => {
      const { GET } = await import("@/app/api/admin/suppliers/[id]/skus/route");

      const futureRes = await GET(
        new Request("http://localhost/api/admin/suppliers/sup-1/skus?quote_id=quote-2030"),
        { params: Promise.resolve({ id: "sup-1" }) },
      );
      expect(futureRes.status).toBe(200);
      const futureJson = await futureRes.json();
      expect(futureJson.data.is_active).toBe(true);
      expect(futureJson.data.is_effective).toBe(false);

      routeState.quoteRow = {
        ...routeState.quoteRow,
        id: "quote-now",
        effective_from: new Date("2025-01-01T00:00:00Z"),
      };
      const activeRes = await GET(
        new Request("http://localhost/api/admin/suppliers/sup-1/skus?quote_id=quote-now"),
        { params: Promise.resolve({ id: "sup-1" }) },
      );
      expect(activeRes.status).toBe(200);
      const activeJson = await activeRes.json();
      expect(activeJson.data.is_active).toBe(true);
      expect(activeJson.data.is_effective).toBe(true);
    });
  });
});
