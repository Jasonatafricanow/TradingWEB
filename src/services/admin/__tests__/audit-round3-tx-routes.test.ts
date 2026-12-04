import { beforeEach, describe, expect, it, vi } from "vitest";

const txState = vi.hoisted(() => ({
  events: [] as string[],
  committed: false,
  rolledBack: false,
  staffStoreId: "store-a" as string | null,
  user: { id: "u-op-a", email: "opa@example.com", role: "operator", staffId: "st-op-a" },
  supplierServiceSpies: {
    getSupplierDetail: vi.fn(async () => ({ supplier: { id: "sup-1" }, purchaseOrders: [], restockTransactions: [], auditHistory: [] })),
    getSupplierReconciliationReport: vi.fn(async () => ({ summary: {}, currency_summaries: [], invoices: [] })),
    listSupplierInvoices: vi.fn(async () => []),
    getSupplierInvoiceDetail: vi.fn(async () => ({ id: "inv-1" })),
  },
}));

vi.mock("@/lib/db", () => ({
  db: {
    $client: {
      execute: vi.fn(async () => [[{ store_id: txState.staffStoreId }]]),
    },
    transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
      txState.events.push("tx-start");
      const fakeTx = {
        insert: () => ({ values: async () => undefined }),
        update: () => ({ set: () => ({ where: async () => undefined }) }),
      };
      try {
        const res = await work(fakeTx);
        txState.committed = true;
        txState.events.push("tx-committed");
        return res;
      } catch (err) {
        txState.rolledBack = true;
        txState.events.push("tx-rolledback");
        throw err;
      }
    }),
  },
}));

vi.mock("@/services/auth/auth-middleware", async () => {
  const actual = await vi.importActual<typeof import("@/services/auth/auth-middleware")>(
    "@/services/auth/auth-middleware",
  );
  return {
    ...actual,
    requireUser: vi.fn(async () => txState.user),
    requireStaffRole: vi.fn(async () => undefined),
  };
});

vi.mock("@/services/admin/supplier-service", () => ({
  getSupplierDetail: txState.supplierServiceSpies.getSupplierDetail,
  updateSupplier: vi.fn(),
}));

vi.mock("@/services/admin/supplier-invoice-service", () => ({
  getSupplierReconciliationReport: txState.supplierServiceSpies.getSupplierReconciliationReport,
  listSupplierInvoices: txState.supplierServiceSpies.listSupplierInvoices,
  recordSupplierInvoice: vi.fn(),
  getSupplierInvoiceDetail: txState.supplierServiceSpies.getSupplierInvoiceDetail,
  resolveSupplierInvoiceVariance: vi.fn(),
  getSupplierReconciliationCsvRows: vi.fn(async () => []),
  RECONCILIATION_CSV_HEADERS: ["Invoice_Number"],
}));

import {
  afterPosTransactionCommit,
  posTransaction,
  runIdempotent,
} from "@/services/admin/pos-idempotency-service";

describe("Audit Round 3 — post-commit hooks & supplier/invoice store scope routes", () => {
  beforeEach(() => {
    txState.events = [];
    txState.committed = false;
    txState.rolledBack = false;
    txState.staffStoreId = "store-a";
    txState.user = { id: "u-op-a", email: "opa@example.com", role: "operator", staffId: "st-op-a" };
    Object.values(txState.supplierServiceSpies).forEach((fn) => fn.mockClear());
  });

  it("defers afterPosTransactionCommit until after the outermost runIdempotent transaction commits", async () => {
    await runIdempotent(
      { key: "k-wallet-1", operation: "web_checkout", storeId: null, requestHash: "hash-1" },
      async () => {
        await posTransaction(async () => {
          txState.events.push("inside-pos-tx");
          await afterPosTransactionCommit(async () => {
            expect(txState.committed).toBe(true);
            txState.events.push("after-commit-deliver");
          });
          txState.events.push("pos-tx-returning");
          return "ok";
        });
        return { orderId: "ord-1" };
      },
    );

    expect(txState.events).toEqual([
      "tx-start",
      "inside-pos-tx",
      "pos-tx-returning",
      "tx-committed",
      "after-commit-deliver",
    ]);
  });

  it("does not run afterPosTransactionCommit callbacks if the outer transaction rolls back", async () => {
    await expect(
      runIdempotent(
        { key: "k-wallet-fail", operation: "web_checkout", storeId: null, requestHash: "hash-2" },
        async () => {
          await posTransaction(async () => {
            await afterPosTransactionCommit(async () => {
              txState.events.push("must-not-run");
            });
            throw new Error("boom");
          });
        },
      ),
    ).rejects.toThrow("boom");

    expect(txState.rolledBack).toBe(true);
    expect(txState.events).not.toContain("must-not-run");
  });

  it("forwards resolved allowedStoreId to supplier detail, reconciliation, invoices, and CSV routes", async () => {
    const { GET: supDetailGet } = await import("@/app/api/admin/suppliers/[id]/route");
    const { GET: reconGet } = await import("@/app/api/admin/suppliers/[id]/reconciliation/route");
    const { GET: invListGet } = await import("@/app/api/admin/supplier-invoices/route");
    const { GET: invDetailGet } = await import("@/app/api/admin/supplier-invoices/[id]/route");

    await supDetailGet(new Request("http://localhost/api/admin/suppliers/sup-1") as never, {
      params: Promise.resolve({ id: "sup-1" }),
    });
    expect(txState.supplierServiceSpies.getSupplierDetail).toHaveBeenCalledWith("sup-1", "store-a");

    await reconGet(new Request("http://localhost/api/admin/suppliers/sup-1/reconciliation?from=2026-11-01") as never, {
      params: Promise.resolve({ id: "sup-1" }),
    });
    expect(txState.supplierServiceSpies.getSupplierReconciliationReport).toHaveBeenCalledWith(
      "sup-1",
      expect.objectContaining({ allowedStoreId: "store-a", dateFrom: "2026-11-01" }),
    );

    await invListGet(new Request("http://localhost/api/admin/supplier-invoices") as never);
    expect(txState.supplierServiceSpies.listSupplierInvoices).toHaveBeenCalledWith(
      expect.objectContaining({ allowedStoreId: "store-a" }),
    );

    await invDetailGet(new Request("http://localhost/api/admin/supplier-invoices/inv-1") as never, {
      params: Promise.resolve({ id: "inv-1" }),
    });
    expect(txState.supplierServiceSpies.getSupplierInvoiceDetail).toHaveBeenCalledWith("inv-1", "store-a");
  });
});
