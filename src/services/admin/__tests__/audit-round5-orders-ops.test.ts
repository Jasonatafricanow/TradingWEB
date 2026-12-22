import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  user: { id: "u-op-a", email: "opa@example.com", role: "operator", staffId: "st-op-a" } as {
    id: string;
    email: string;
    role: string;
    staffId?: string;
  },
  staffStoreId: "store-a" as string | null,
  warehouseOwners: new Map<string, string[]>([
    ["wh-a", ["store-a"]],
    ["wh-b", ["store-b"]],
  ]),
  executeLog: [] as Array<{ sql: string; params: unknown[] }>,
  executeHandler: null as null | ((sql: string, params: unknown[]) => unknown),
  txSelectQueue: [] as unknown[][],
  txUpdateCalls: [] as Array<{ values: Record<string, unknown> }>,
  txInsertCalls: [] as Array<{ values: unknown }>,
  txUpdateAffectedRows: 1,
  dbSelectQueue: [] as unknown[][],
  dbUpdateCalls: [] as Array<{ values: Record<string, unknown> }>,
  dbInsertCalls: [] as Array<{ values: unknown }>,
  dbUpdateAffectedRows: 1,
  restoreWalletSpy: vi.fn(async () => 5000),
  reverseCommissionSpy: vi.fn(async () => ({ reversed: "5.00", matured: false })),
  applyRefundEffectsSpy: vi.fn(async () => ({ commission: { reversed: "5.00", matured: false }, walletRestoredCents: 1000 })),
  restoreInventoryForOrderSpy: vi.fn(async () => undefined),
  deductInventorySpy: vi.fn(async () => ({ deducted: false, items: [] })),
  recordOrderPaymentSpy: vi.fn(async () => undefined),
  addTimelineSpy: vi.fn(async () => undefined),
  insertTimelineSpy: vi.fn(async () => undefined),
  sendEmailSpy: vi.fn(async () => undefined),
  recordPaidEventsSpy: vi.fn(async () => null),
  deliverEmailSpy: vi.fn(async () => undefined),
  logActionSpy: vi.fn(async () => undefined),
  recordRefundReqSpy: vi.fn(async () => undefined),
}));

function makeQueryChain(queue: unknown[][]) {
  const result = queue.shift() ?? [];
  const chain: Record<string, unknown> = {
    from: () => chain,
    leftJoin: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    groupBy: () => chain,
    for: () => chain,
    limit: () => chain,
    then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

function makeTx() {
  return {
    select: vi.fn(() => makeQueryChain(state.txSelectQueue)),
    update: vi.fn(() => ({
      set: (values: Record<string, unknown>) => {
        state.txUpdateCalls.push({ values });
        return {
          where: async () => [{ affectedRows: state.txUpdateAffectedRows }],
        };
      },
    })),
    insert: vi.fn(() => ({
      values: async (values: unknown) => {
        state.txInsertCalls.push({ values });
        return [{ affectedRows: 1 }];
      },
    })),
    execute: vi.fn(async (sqlObj: unknown) => {
      state.executeLog.push({ sql: String(sqlObj), params: [] });
      return [[]];
    }),
  };
}

vi.mock("@/config/constants", async () => {
  const actual = await vi.importActual<typeof import("@/config/constants")>("@/config/constants");
  return { ...actual, IS_DEMO_MODE: false };
});

vi.mock("@/lib/db", () => ({
  db: {
    $client: {
      execute: vi.fn(async (sqlText: string, params: unknown[] = []) => {
        state.executeLog.push({ sql: sqlText, params });
        if (state.executeHandler) {
          const handled = state.executeHandler(sqlText, params);
          if (handled !== undefined) return handled;
        }
        if (sqlText.includes("SELECT store_id FROM staff")) {
          return [[{ store_id: state.staffStoreId }]];
        }
        if (sqlText.includes("SELECT id FROM stores WHERE warehouse_id = ?")) {
          const whId = String(params[0] ?? "");
          const owners = state.warehouseOwners.get(whId) ?? [];
          return [owners.map((id) => ({ id }))];
        }
        return [[]];
      }),
    },
    select: vi.fn(() => makeQueryChain(state.dbSelectQueue)),
    update: vi.fn(() => ({
      set: (values: Record<string, unknown>) => {
        state.dbUpdateCalls.push({ values });
        return {
          where: async () => [{ affectedRows: state.dbUpdateAffectedRows }],
        };
      },
    })),
    insert: vi.fn(() => ({
      values: async (values: unknown) => {
        state.dbInsertCalls.push({ values });
        return [{ affectedRows: 1 }];
      },
    })),
    transaction: vi.fn(async (work: (tx: ReturnType<typeof makeTx>) => Promise<unknown>) => work(makeTx())),
  },
}));

vi.mock("@/services/auth/auth-middleware", async () => {
  const actual = await vi.importActual<typeof import("@/services/auth/auth-middleware")>(
    "@/services/auth/auth-middleware",
  );
  return {
    ...actual,
    requireUser: vi.fn(async () => state.user),
    requireStaffRole: vi.fn(async () => undefined),
  };
});

vi.mock("@/services/promotions/wallet-service", () => ({
  restoreWalletForOrder: state.restoreWalletSpy,
  debitWalletForOrder: vi.fn(async () => []),
  getWalletBalanceCents: vi.fn(async () => 0),
}));

vi.mock("@/services/promotions/program-settings", () => ({
  getProgramSettings: vi.fn(async () => ({
    wallet: { enabled: true, maxPercent: 100, restoreGraceDays: 30 },
    membership: { enabled: false, stackMode: "best" },
    affiliate: { enabled: true },
  })),
}));

vi.mock("@/services/promotions/commission-ledger", () => ({
  reverseCommissionForRefund: state.reverseCommissionSpy,
  accrueCommissionForPaidOrder: vi.fn(async () => null),
  resolveCheckoutAffiliate: vi.fn(async () => null),
}));

vi.mock("@/services/promotions/refund-effects", () => ({
  applyRefundMoneyEffects: state.applyRefundEffectsSpy,
}));

vi.mock("@/services/orders/order-stock-service", () => ({
  restoreInventoryForOrder: state.restoreInventoryForOrderSpy,
  deductInventoryForOrderInTransaction: state.deductInventorySpy,
}));

vi.mock("@/services/orders/order-payment-service", () => ({
  recordOrderPayment: state.recordOrderPaymentSpy,
}));

vi.mock("@/services/orders/order-timeline", () => ({
  addOrderTimeline: state.addTimelineSpy,
  insertOrderTimeline: state.insertTimelineSpy,
}));

vi.mock("@/services/notifications/order-notification-service", () => ({
  sendCustomerOrderEmail: state.sendEmailSpy,
  recordDeliveryFailedEvent: vi.fn(async () => undefined),
  recordOrderPaidEvents: state.recordPaidEventsSpy,
  recordPaymentConflictEvent: vi.fn(async () => undefined),
  deliverQueuedEmailSafely: state.deliverEmailSpy,
  recordRefundRequestedEvent: state.recordRefundReqSpy,
}));

vi.mock("@/services/admin/audit-service", () => ({
  logAction: state.logActionSpy,
  logActionSafely: state.logActionSpy,
}));

import {
  cancelAction,
  createRefundAction,
  fulfillAction,
  markDeliveredAction,
  markDeliveringAction,
  markDeliveryFailedAction,
  markPaidAction,
} from "@/services/admin/order-actions-service";
import { getAdminOrderDetail, getOrderStats, updateAdminOrder } from "@/services/admin/orders-service";
import { markOrderPaidIfNotAlready } from "@/services/orders/order-service";
import {
  completeRefund,
  createRefund,
  databasePosReturnDependencies,
  preparePosReturn,
  processRefund,
} from "@/services/admin/refund-service";
import {
  addTrackingEvent,
  createShipment,
  getShipment,
  listShipments,
  normalizeTrackingEvents,
  updateShipment,
} from "@/services/admin/shipment-service";
import { resolveCanonicalLocationWithTx } from "@/services/admin/location-inventory-service";
import { databasePosInventoryDependencies } from "@/services/admin/inventory-service";
import { updateWarehouse } from "@/services/admin/warehouse-service";
import { allocateInventory, restoreInventory, type InventoryAllocationRepository } from "@/services/inventory/inventory-allocation-service";

function resetMocks() {
  state.user = { id: "u-op-a", email: "opa@example.com", role: "operator", staffId: "st-op-a" };
  state.staffStoreId = "store-a";
  state.executeLog = [];
  state.executeHandler = null;
  state.txSelectQueue = [];
  state.txUpdateCalls = [];
  state.txInsertCalls = [];
  state.txUpdateAffectedRows = 1;
  state.dbSelectQueue = [];
  state.dbUpdateCalls = [];
  state.dbInsertCalls = [];
  state.dbUpdateAffectedRows = 1;
  vi.clearAllMocks();
}

describe("Audit Round 5 — Daily Operations regressions (Orders, Refunds, Shipments, Inventory, Warehouses, Transfers)", () => {
  beforeEach(resetMocks);

  describe("P0 · #1 Orders store-scope isolation & timeline operator_id", () => {
    it("blocks cross-store access on order action sub-routes and timeline route", async () => {
      const storeBOrder = {
        id: "ord-b",
        order_no: "ORD-B",
        store_id: "store-b",
        status: "paid",
        payment_status: "paid",
        financial_status: "paid",
        fulfillment_status: "unfulfilled",
        total_amount: "20.00",
        wallet_amount: "0.00",
        refunded_total: "0.00",
        currency: "USD",
      };

      const routes = [
        () => import("@/app/api/admin/orders/[id]/mark-paid/route"),
        () => import("@/app/api/admin/orders/[id]/cancel/route"),
        () => import("@/app/api/admin/orders/[id]/fulfill/route"),
        () => import("@/app/api/admin/orders/[id]/create-refund/route"),
        () => import("@/app/api/admin/orders/[id]/add-note/route"),
        () => import("@/app/api/admin/orders/[id]/update-tracking/route"),
        () => import("@/app/api/admin/orders/[id]/mark-delivering/route"),
        () => import("@/app/api/admin/orders/[id]/mark-delivered/route"),
        () => import("@/app/api/admin/orders/[id]/mark-delivery-failed/route"),
      ];

      for (const loadRoute of routes) {
        state.dbSelectQueue = [[storeBOrder]];
        state.txSelectQueue = [[storeBOrder]];
        const mod = await loadRoute();
        const res = await mod.POST(
          new NextRequest("http://localhost/api/admin/orders/ord-b/action", {
            method: "POST",
            body: JSON.stringify({ amount: "10.00", reason: "test", note: "n", tracking_number: "TRK1" }),
          }),
          { params: Promise.resolve({ id: "ord-b" }) },
        );
        expect(res.status).toBe(403);
      }

      // Timeline GET & POST cross-store -> 403
      const timelineMod = await import("@/app/api/admin/orders/[id]/timeline/route");
      state.dbSelectQueue = [[{ id: "ord-b", store_id: "store-b" }]];
      const tlGetRes = await timelineMod.GET(
        new Request("http://localhost/api/admin/orders/ord-b/timeline"),
        { params: Promise.resolve({ id: "ord-b" }) },
      );
      expect(tlGetRes.status).toBe(403);

      // Timeline POST on missing order -> 404
      state.dbSelectQueue = [[]];
      const tlMissingRes = await timelineMod.POST(
        new Request("http://localhost/api/admin/orders/missing/timeline", {
          method: "POST",
          body: JSON.stringify({ action: "note", description: "hi", operator_id: "spoofed-admin" }),
        }),
        { params: Promise.resolve({ id: "missing" }) },
      );
      expect(tlMissingRes.status).toBe(404);

      // Timeline POST on same-store order uses authenticated user.id, never forged body.operator_id
      state.dbSelectQueue = [[{ id: "ord-a", store_id: "store-a" }]];
      const tlPostRes = await timelineMod.POST(
        new Request("http://localhost/api/admin/orders/ord-a/timeline", {
          method: "POST",
          body: JSON.stringify({ action: "note", description: "ok", operator_id: "spoofed-admin" }),
        }),
        { params: Promise.resolve({ id: "ord-a" }) },
      );
      expect(tlPostRes.status).toBe(200);
      expect(state.dbInsertCalls[0]?.values).toMatchObject({
        order_id: "ord-a",
        operator_id: "u-op-a",
      });
    });

    it("scopes /api/admin/orders/stats and getAdminOrderDetail customer_orders to allowedStoreId", async () => {
      await getOrderStats("store-a");
      expect(state.executeLog.every((q) => q.sql.includes("store_id = ?") && q.params.includes("store-a"))).toBe(true);

      state.executeLog = [];
      state.executeHandler = (sql) => {
        if (sql.includes("SELECT * FROM orders WHERE id = ?")) {
          return [[{ id: "ord-a", store_id: "store-a", buyer_email: "c@example.com", user_id: "cust-1" }]];
        }
        return [[]];
      };
      await getAdminOrderDetail("ord-a", "store-a");
      const customerOrdersQuery = state.executeLog.find((q) => q.sql.includes("buyer_email = ?"));
      expect(customerOrdersQuery?.sql).toContain("store_id = ?");
      expect(customerOrdersQuery?.params).toContain("store-a");
    });

    it("enforces store_id and status/payment_status consistency on POST /api/admin/orders", async () => {
      const { POST } = await import("@/app/api/admin/orders/route");

      // Cross-store store_id rejected
      const crossRes = await POST(
        new NextRequest("http://localhost/api/admin/orders", {
          method: "POST",
          body: JSON.stringify({ store_id: "store-b", status: "paid", total_amount: "50.00" }),
        }),
      );
      expect(crossRes.status).toBe(403);

      // Inconsistent paid status with unpaid payment_status rejected
      const badRes = await POST(
        new NextRequest("http://localhost/api/admin/orders", {
          method: "POST",
          body: JSON.stringify({ status: "paid", payment_status: "unpaid", total_amount: "50.00" }),
        }),
      );
      expect(badRes.status).toBe(400);

      // Valid paid order automatically binds allowedStoreId and sets payment_status & financial_status to paid
      state.dbSelectQueue = [[{ id: "ord-new", store_id: "store-a", status: "paid", payment_status: "paid", financial_status: "paid" }]];
      const okRes = await POST(
        new NextRequest("http://localhost/api/admin/orders", {
          method: "POST",
          body: JSON.stringify({ status: "paid", total_amount: "50.00" }),
        }),
      );
      expect(okRes.status).toBe(200);
      expect(state.txInsertCalls[0]?.values).toMatchObject({
        store_id: "store-a",
        status: "paid",
        payment_status: "paid",
        financial_status: "paid",
      });
    });
  });

  describe("P0 · #2 Refunds store scope & strict admin-only payout/reconcile", () => {
    it("blocks managers from payout and reconcile even when granted refunds section", async () => {
      state.user = { id: "u-mgr", email: "m@example.com", role: "manager", staffId: "st-mgr" };
      const { PUT } = await import("@/app/api/admin/refunds/route");

      const payoutRes = await PUT(
        new NextRequest("http://localhost/api/admin/refunds", {
          method: "PUT",
          body: JSON.stringify({ id: "rf-1", action: "payout" }),
        }),
      );
      expect(payoutRes.status).toBe(403);

      const reconcileRes = await PUT(
        new NextRequest("http://localhost/api/admin/refunds", {
          method: "PUT",
          body: JSON.stringify({ id: "rf-1", action: "reconcile", transaction_id: "tx-1" }),
        }),
      );
      expect(reconcileRes.status).toBe(403);
    });

    it("enforces store scope on GET/POST refunds, GET refunds/[id], and POST refunds/bulk", async () => {
      const refundsMod = await import("@/app/api/admin/refunds/route");
      const refundByIdMod = await import("@/app/api/admin/refunds/[id]/route");
      const bulkMod = await import("@/app/api/admin/refunds/bulk/route");

      // GET list filters by o.store_id = store-a
      await refundsMod.GET(new NextRequest("http://localhost/api/admin/refunds"));
      expect(state.executeLog.some((q) => q.sql.includes("o.store_id = ?") && q.params.includes("store-a"))).toBe(true);

      // GET [id] on store-b refund -> 403
      state.executeHandler = (sql) => {
        if (sql.includes("FROM refunds r")) return [[{ id: "rf-b", order_id: "ord-b", store_id: "store-b" }]];
        return undefined;
      };
      const getByIdRes = await refundByIdMod.GET(
        new NextRequest("http://localhost/api/admin/refunds/rf-b"),
        { params: Promise.resolve({ id: "rf-b" }) },
      );
      expect(getByIdRes.status).toBe(403);

      // POST bulk containing store-b refund -> 403
      state.executeHandler = (sql) => {
        if (sql.includes("SELECT r.id, o.store_id FROM refunds")) {
          return [[{ id: "rf-b", store_id: "store-b" }]];
        }
        return undefined;
      };
      const bulkRes = await bulkMod.POST(
        new NextRequest("http://localhost/api/admin/refunds/bulk", {
          method: "POST",
          body: JSON.stringify({ ids: ["rf-b"], action: "approved" }),
        }),
      );
      expect(bulkRes.status).toBe(403);
    });
  });

  describe("P0 · #3 Shipments, Restock & Transfers store scope", () => {
    it("blocks cross-store shipment creation, reads, updates, and store_id overwrite", async () => {
      // Cross-store order on createShipment -> 403
      state.dbSelectQueue = [[{ id: "ord-b", store_id: "store-b" }]];
      await expect(createShipment({ order_id: "ord-b" }, "store-a")).rejects.toMatchObject({ status: 403 });

      // Cross-store updateShipment -> 403
      state.dbSelectQueue = [[{ shipments: { id: "sh-b", store_id: "store-b" }, orders: { store_id: "store-b" } }]];
      await expect(updateShipment("sh-b", { status: "shipped" }, "store-a")).rejects.toMatchObject({ status: 403 });

      // Same-store updateShipment trying to overwrite store_id -> 403
      state.dbSelectQueue = [[{ shipments: { id: "sh-a", store_id: "store-a" }, orders: { store_id: "store-a" } }]];
      await expect(updateShipment("sh-a", { store_id: "store-b" }, "store-a")).rejects.toMatchObject({ status: 403 });
    });

    it("enforces store scope on POST /api/admin/inventory/restock", async () => {
      const { POST } = await import("@/app/api/admin/inventory/restock/route");
      const res = await POST(
        new NextRequest("http://localhost/api/admin/inventory/restock", {
          method: "POST",
          body: JSON.stringify({
            supplierId: "sup-1",
            productId: "prod-1",
            warehouseId: "wh-b",
            quantity: 5,
          }),
        }),
      );
      expect(res.status).toBe(403);
    });

    it("scopes GET /api/admin/inventory/transfers to store-a", async () => {
      const { GET } = await import("@/app/api/admin/inventory/transfers/route");
      const res = await GET(new NextRequest("http://localhost/api/admin/inventory/transfers"));
      expect(res.status).toBe(200);
      expect(
        state.executeLog.some((q) => q.sql.includes("st.store_id = ?") && q.params.includes("store-a")),
      ).toBe(true);
    });
  });

  describe("P0 · #4 & P1 · #9 100% wallet-paid order recovery & non-PayPal web refunds", () => {
    it("restores wallet and reverses commission when cancelling an unfulfilled 100% wallet-paid order", async () => {
      const walletOrder = {
        id: "ord-wallet",
        order_no: "ORD-W1",
        store_id: "store-a",
        user_id: "cust-1",
        status: "paid",
        payment_status: "paid",
        financial_status: "paid",
        fulfillment_status: "unfulfilled",
        payment_method: "wallet",
        total_amount: "0.00",
        wallet_amount: "50.00",
        refunded_total: "0.00",
        currency: "USD",
      };
      state.txSelectQueue = [[walletOrder], []];
      state.dbSelectQueue = [[{ ...walletOrder, status: "cancelled", payment_status: "refunded" }]];
      const result = await cancelAction("ord-wallet", { id: "u-op-a", allowedStoreId: "store-a" }, "customer cancelled");
      expect(result.changed).toBe(true);
      expect(state.restoreWalletSpy).toHaveBeenCalledWith(
        "ord-wallet",
        expect.anything(),
        expect.objectContaining({ graceDays: 30 }),
      );
      expect(state.reverseCommissionSpy).toHaveBeenCalledWith(
        expect.objectContaining({ order: walletOrder, refundCents: 5000, full: true }),
        expect.anything(),
      );
      expect(state.txUpdateCalls[0]?.values).toMatchObject({
        payment_status: "refunded",
        financial_status: "refunded",
        refunded_total: "50.00",
      });
    });

    it("allows creating & completing refunds on 100% wallet-paid and non-PayPal web orders, while rejecting POS orders", async () => {
      // Reject POS orders in web createRefund
      state.txSelectQueue = [[{ id: "ord-pos", source: "pos", payment_status: "paid", total_amount: "20.00", wallet_amount: "0.00" }]];
      await expect(
        createRefund({ order_id: "ord-pos", amount: "10.00", reason: "pos" }),
      ).rejects.toMatchObject({ code: "WEB_ORDER_REQUIRED", status: 409 });

      // Allow createRefundAction up to total_amount + wallet_amount on 100% wallet-paid order
      const walletOrder = {
        id: "ord-w2",
        order_no: "ORD-W2",
        store_id: "store-a",
        user_id: "cust-1",
        source: "web",
        payment_status: "paid",
        payment_method: "wallet",
        total_amount: "0.00",
        wallet_amount: "50.00",
        refunded_total: "0.00",
        currency: "USD",
      };
      state.dbSelectQueue = [[walletOrder]];
      state.txSelectQueue = [[walletOrder], [], [{ id: "rf-w2", amount: "50.00", status: "pending" }]];
      const created = await createRefundAction("ord-w2", { id: "u-op-a" }, { amount: 50, reason: "wallet refund" });
      expect(created).toMatchObject({ amount: "50.00", status: "pending" });

      // Complete non-PayPal web refund (COD / Stripe / wallet) without PayPal API
      const codRefund = { id: "rf-cod", order_id: "ord-cod", amount: "25.00", status: "approved", admin_note: null, processed_by: null };
      const codOrder = {
        id: "ord-cod",
        order_no: "ORD-COD",
        source: "web",
        payment_method: "cod",
        total_amount: "25.00",
        wallet_amount: "0.00",
        refunded_total: "0.00",
        currency: "MZN",
      };
      state.txSelectQueue = [[codRefund], [codOrder], [codRefund], [{ ...codRefund, status: "completed" }]];
      state.txUpdateCalls = [];
      const completed = await completeRefund("rf-cod", "BANK-REF-1", "admin-1");
      expect(completed).toMatchObject({ status: "completed" });
      expect(state.txUpdateCalls[1]?.values).toMatchObject({
        refunded_total: "25.00",
        financial_status: "refunded",
        payment_status: "refunded",
      });
      expect(state.applyRefundEffectsSpy).toHaveBeenCalledWith(
        codOrder,
        { key: "rf-cod", cents: 2500, full: true },
        expect.anything(),
      );
    });
  });

  describe("P1 · #5 Shipments row flattening, 404, and tracking_events JSON handling", () => {
    it("flattens joined rows, returns null when missing, and avoids JSON.stringify on tracking_events", async () => {
      state.dbSelectQueue = [[
        {
          shipments: { id: "sh-1", order_id: "ord-1", store_id: "store-a", status: "shipped", tracking_events: '[{"status":"shipped"}]' },
          orders: { id: "ord-1", order_no: "ORD-1", store_id: "store-a" },
          stores: { id: "store-a", name: "Maputo Store" },
        },
      ]];
      const listed = await listShipments();
      expect(listed.data[0]).toMatchObject({
        id: "sh-1",
        order: { order_no: "ORD-1" },
        orders: { order_no: "ORD-1" },
        store: { name: "Maputo Store" },
        stores: { name: "Maputo Store" },
        tracking_events: [{ status: "shipped" }],
      });

      // Not found returns data: null
      state.dbSelectQueue = [[]];
      const missing = await getShipment("sh-missing");
      expect(missing.data).toBeNull();

      // Defensive parsing for double-stringified events
      expect(normalizeTrackingEvents(JSON.stringify(JSON.stringify([{ status: "in_transit" }])))).toEqual([
        { status: "in_transit" },
      ]);

      // addTrackingEvent persists a raw array, NOT a JSON string
      state.dbSelectQueue = [
        [{ shipments: { id: "sh-1", store_id: "store-a", status: "shipped", tracking_events: '[{"status":"shipped"}]' }, orders: { store_id: "store-a" } }],
        [{ id: "sh-1", status: "delivered", tracking_events: [{ status: "shipped" }, { status: "delivered", timestamp: "2026-12-04T00:00:00Z" }] }],
      ];
      await addTrackingEvent("sh-1", { status: "delivered", timestamp: "2026-12-04T00:00:00Z" });
      expect(Array.isArray(state.dbUpdateCalls[0]?.values.tracking_events)).toBe(true);
    });
  });

  describe("P1 · #7 & #13 Store-linked warehouse canonical location resolution & POS multi-variant check", () => {
    it("resolves canonical (storeId, warehouseId) when mutating by warehouseId with storeId=null", async () => {
      const tx = makeTx();
      state.txSelectQueue = [[{ id: "store-a" }]];
      const resolved = await resolveCanonicalLocationWithTx(tx as never, {
        storeId: null,
        warehouseId: "wh-a",
      });
      expect(resolved).toEqual({ storeId: "store-a", warehouseId: "wh-a" });
    });

    it("rejects variant_id = null in POS inventory adjustment when product has active variants", async () => {
      const tx = makeTx();
      state.txSelectQueue = [[{ title: "T-Shirt", sku: "TS-1" }], [{ id: "var-red" }]];
      const rejected = await databasePosInventoryDependencies.validateProductVariant("prod-1", null, tx as never);
      expect(rejected).toBeNull();

      state.txSelectQueue = [[{ title: "Mug", sku: "MG-1" }], []];
      const allowed = await databasePosInventoryDependencies.validateProductVariant("prod-2", null, tx as never);
      expect(allowed).toEqual({ productTitle: "Mug", variantTitle: null, sku: "MG-1" });
    });
  });

  describe("P1 · #8, #10, #11 Order state machine, refunded re-pay block, and $0.00 finalization", () => {
    it("blocks re-paying refunded orders in markPaidAction and updateAdminOrder", async () => {
      const refundedOrder = {
        id: "ord-ref",
        order_no: "ORD-REF",
        store_id: "store-a",
        status: "paid",
        payment_status: "refunded",
        financial_status: "refunded",
        fulfillment_status: "unfulfilled",
        total_amount: "30.00",
        wallet_amount: "0.00",
        refunded_total: "30.00",
      };
      state.dbSelectQueue = [[refundedOrder]];
      await expect(markPaidAction("ord-ref", { id: "u-op-a" })).rejects.toMatchObject({ status: 409 });

      state.dbSelectQueue = [[refundedOrder]];
      await expect(updateAdminOrder("ord-ref", { paymentStatus: "paid" })).rejects.toMatchObject({ status: 409 });
    });

    it("enforces action guards and blocks updateAdminOrder from downgrading paid->unpaid or cancelling delivered orders", async () => {
      const unpaid = { id: "o1", status: "pending", payment_status: "unpaid", financial_status: "pending", fulfillment_status: "unfulfilled", total_amount: "10.00", wallet_amount: "5.00" };
      state.dbSelectQueue = [[unpaid]];
      await expect(fulfillAction("o1", { id: "u1" })).rejects.toMatchObject({ status: 409 });

      state.dbSelectQueue = [[unpaid]];
      await expect(markDeliveringAction("o1", { id: "u1" })).rejects.toMatchObject({ status: 409 });

      state.dbSelectQueue = [[unpaid]];
      await expect(markDeliveredAction("o1", { id: "u1" })).rejects.toMatchObject({ status: 409 });

      const delivering = { ...unpaid, status: "delivering", payment_status: "paid", financial_status: "paid" };
      state.txSelectQueue = [[delivering]];
      await expect(cancelAction("o1", { id: "u1" })).rejects.toMatchObject({ status: 409 });

      const delivered = { ...delivering, status: "delivered", fulfillment_status: "fulfilled" };
      state.dbSelectQueue = [[delivered]];
      await expect(markDeliveryFailedAction("o1", { id: "u1" })).rejects.toMatchObject({ status: 409 });

      // updateAdminOrder blocks paid -> unpaid downgrade
      state.dbSelectQueue = [[delivering]];
      await expect(updateAdminOrder("o1", { paymentStatus: "unpaid" })).rejects.toMatchObject({ status: 409 });

      // updateAdminOrder blocks cancelling delivered order
      state.dbSelectQueue = [[delivered]];
      await expect(updateAdminOrder("o1", { status: "cancelled" })).rejects.toMatchObject({ status: 409 });
    });

    it("skips recordOrderPayment for 100%-discounted $0.00 order with $0.00 wallet share", async () => {
      const freeOrder = {
        id: "ord-free",
        order_no: "ORD-FREE",
        source: "web",
        status: "paid",
        payment_status: "paid",
        financial_status: "paid",
        total_amount: "0.00",
        wallet_amount: "0.00",
        coupon_id: null,
        store_id: null,
        payment_method: "manual",
      };
      state.txSelectQueue = [[freeOrder], [freeOrder]];
      const res = await markOrderPaidIfNotAlready("ord-free", { payment_id: "manual:admin" });
      expect(res.transitioned).toBe(true);
      expect(state.recordOrderPaymentSpy).not.toHaveBeenCalled();
    });
  });

  describe("P1 · #12 & P2 · #15 POS cancelled return rejection, full refund payment_status, and decideRefund", () => {
    it("rejects POS return on cancelled orders and sets payment_status=refunded on full POS refund", async () => {
      const deps = {
        lockOriginalOrder: vi.fn(async () => ({
          id: "pos-1",
          storeId: "store-a",
          source: "pos",
          status: "cancelled",
          total: "10.00",
          refundedTotal: "0.00",
          currency: "USD",
        })),
      };
      await expect(
        preparePosReturn({ orderId: "pos-1", storeId: "store-a", returnItems: [{ order_item_id: "i1", quantity: 1, restock: true }] }, deps as never, {} as never),
      ).rejects.toMatchObject({ code: "ORDER_CANCELLED", status: 409 });

      const tx = makeTx();
      await databasePosReturnDependencies.updateOriginalOrder(
        { orderId: "pos-1", refundedTotal: "10.00", fullyRefunded: true },
        tx as never,
      );
      expect(state.txUpdateCalls[0]?.values).toMatchObject({
        financial_status: "refunded",
        payment_status: "refunded",
      });
    });

    it("throws 404/409 in decideRefund when missing or non-pending and persists admin_note on approval", async () => {
      state.txSelectQueue = [[]];
      await expect(processRefund("rf-missing", "approved", "ok", "admin")).rejects.toMatchObject({ status: 404 });

      state.txSelectQueue = [[{ id: "rf-done", order_id: "o1", status: "completed", amount: "10.00" }]];
      await expect(processRefund("rf-done", "approved", "ok", "admin")).rejects.toMatchObject({ status: 409 });

      state.txSelectQueue = [
        [{ id: "rf-pend", order_id: "o1", status: "pending", amount: "10.00" }],
        [{ id: "rf-pend", order_id: "o1", status: "approved", amount: "10.00", admin_note: "approved note" }],
      ];
      state.txUpdateCalls = [];
      await processRefund("rf-pend", "approved", "approved note", "admin");
      expect(state.txUpdateCalls[0]?.values).toMatchObject({
        status: "approved",
        admin_note: "approved note",
      });
    });
  });

  describe("P2 · #14 & #16 Allocation ledger location fields and Warehouse deactivation/sync", () => {
    it("populates inventoryId, storeId, and warehouseId on allocateInventory and restoreInventory transactions", async () => {
      const txEntries: Array<Record<string, unknown>> = [];
      const allocs: Array<{ id: string; orderId: string; inventoryId: string; productId: string; variantId: string | null; quantity: number; restoredQuantity: number }> = [];
      const rows = [{ id: "inv-1", storeId: "store-a", warehouseId: "wh-a", stock: 10 }];
      const repo: InventoryAllocationRepository = {
        saveAllocation: async (input) => { allocs.push({ ...input, id: "al-1", restoredQuantity: 0 }); },
        lockAllocations: async () => allocs.map((a) => ({ ...a })),
        setRestoredQuantity: async (id, qty) => { allocs.find((a) => a.id === id)!.restoredQuantity = qty; },
        lockInventoryRows: async () => rows.map((r) => ({ ...r })),
        setInventoryRowStock: async (id, stock) => { rows.find((r) => r.id === id)!.stock = stock; },
        insertTransaction: async (entry) => { txEntries.push(entry as unknown as Record<string, unknown>); },
      };

      const line = { productId: "p1", variantId: null, productType: "physical", title: "Tea", quantity: 3 };
      await allocateInventory(
        { storeId: "store-a", lines: [line], operatorId: "op-1", referenceType: "order", referenceId: "ord-1", note: "sale" },
        repo,
        {} as never,
      );
      await restoreInventory(
        { originalOrderId: "ord-1", storeId: "store-a", lines: [line], operatorId: "op-1", referenceType: "refund", referenceId: "rf-1", note: "return" },
        repo,
        {} as never,
      );

      expect(txEntries[0]).toMatchObject({ inventoryId: "inv-1", storeId: "store-a", warehouseId: "wh-a", type: "out" });
      expect(txEntries[1]).toMatchObject({ inventoryId: "inv-1", storeId: "store-a", warehouseId: "wh-a", type: "in" });
    });

    it("blocks warehouse deactivation when linked to active store and syncs name/location to linked supplier", async () => {
      // Active store linked -> 409
      state.txSelectQueue = [
        [{ id: "wh-1", name: "Main", location: "Maputo", type: "warehouse", is_active: true }],
        [{ id: "store-a" }],
      ];
      await expect(updateWarehouse("wh-1", { is_active: false })).rejects.toMatchObject({ status: 409 });

      // Renaming/relocating a supplier-type warehouse syncs to linked supplier
      state.txSelectQueue = [
        [{ id: "wh-sup", name: "Old Sup", location: "Old Addr", type: "supplier", is_active: true }],
        [{ id: "sup-1", source_warehouse_id: "wh-sup" }],
        [{ id: "wh-sup", name: "New Sup", location: "New Addr", type: "supplier", is_active: true }],
      ];
      state.txUpdateCalls = [];
      await updateWarehouse("wh-sup", { name: "New Sup", location: "New Addr" });
      expect(state.txUpdateCalls[1]?.values).toMatchObject({
        name: "New Sup",
        address: "New Addr",
      });
    });
  });
});
