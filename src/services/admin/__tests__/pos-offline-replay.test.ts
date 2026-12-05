import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  allocateInventory,
  restoreInventory,
  type InventoryAllocationRepository,
  type InventoryLedgerRow,
} from "@/services/inventory/inventory-allocation-service";
import { parsePosCheckoutRequest, parsePosExchangeRequest } from "../pos-contracts";
import { posCheckout } from "../pos-service";

// ADR-0001: an offline replay is a report of a sale that already happened, not a request.

function contractRequest() {
  return {
    idempotency_key: "till-offline-001",
    store_id: "store-1",
    currency: "USD",
    staff_id: "staff-1",
    customer_id: null,
    note: null,
    fulfillment: { method: "in_store" },
    items: [{ product_id: "product-1", variant_id: null, quantity: 3, line_discount: "0.00" }],
    order_discount: "0.00",
    pricing_preview: { subtotal: "30.00", discount: "0.00", tax: "0.00", total: "30.00" },
    pricing_version: "pricing-v1",
    payments: [{ method: "cash", label: "Cash", amount: "30.00", reference: null }],
  };
}

function checkoutInput(extra: Record<string, unknown> = {}) {
  return {
    ...contractRequest(),
    fulfillment: { method: "in_store" as const },
    ...extra,
    account_user_id: "user-1",
    operator: { accountUserId: "user-1", staffId: "staff-1", storeId: "store-1", deviceId: "till-1", permissions: ["checkout"] },
  };
}

function ledger(rows: InventoryLedgerRow[]) {
  const state = { rows: rows.map((row) => ({ ...row })), allocations: [] as Array<{ id: string; orderId: string; inventoryId: string; productId: string; variantId: string | null; quantity: number; restoredQuantity: number }> };
  const repository: InventoryAllocationRepository = {
    saveAllocation: async (input) => { state.allocations.push({ ...input, id: String(state.allocations.length), restoredQuantity: 0 }); },
    lockAllocations: async (orderId, productId, variantId) => state.allocations.filter((a) => a.orderId === orderId && a.productId === productId && a.variantId === variantId).map((a) => ({ ...a })),
    setRestoredQuantity: async (id, quantity) => { state.allocations.find((a) => a.id === id)!.restoredQuantity = quantity; },
    lockInventoryRows: async () => state.rows.map((row) => ({ ...row })),
    setInventoryRowStock: async (id, stock) => { state.rows.find((row) => row.id === id)!.stock = stock; },
    insertTransaction: async () => undefined,
  };
  return { repository, state };
}

function dependencies(stock: InventoryLedgerRow[]) {
  const { repository, state } = ledger(stock);
  const tx = { kind: "tx" };
  let ids = 0;
  const deps = {
    consumeApprovalToken: vi.fn(),
    getStore: vi.fn().mockResolvedValue({
      id: "store-1", name: "Demo Store", status: "active", currency: "USD", taxRateBps: 0,
      maxUnapprovedDiscountBps: 2000, pricingVersion: "pricing-v1", paymentMethods: ["cash"],
    }),
    validateFulfillment: vi.fn((value) => value),
    priceOrder: vi.fn().mockResolvedValue({
      lines: [{ productId: "product-1", variantId: null, title: "Demo Mug", productType: "physical", sku: "DEMO-MUG",
        unitPrice: "10.00", quantity: 3, lineDiscount: "0.00", lineTotal: "30.00" }],
      subtotal: "30.00", lineDiscountTotal: "0.00", orderDiscount: "0.00", tax: "0.00", total: "30.00",
    }),
    runIdempotent: vi.fn(async (_input, work) => work()),
    transaction: vi.fn(async (work) => work(tx)),
    findOpenShiftId: vi.fn().mockResolvedValue("shift-1"),
    insertOrder: vi.fn(async () => undefined),
    insertOrderItem: vi.fn(async () => undefined),
    allocateInventory: vi.fn((input, innerTx) => allocateInventory(input, repository, innerTx)),
    recordOrderPayment: vi.fn(async (payment) => ({ ...payment, id: "payment-1", createdAt: new Date() })),
    insertTimeline: vi.fn(async () => undefined),
    recordInventoryShortfall: vi.fn(async () => undefined),
    enqueueAuditEvent: vi.fn(async () => undefined),
    newId: vi.fn(() => `id-${++ids}`),
    newOrderNo: vi.fn().mockReturnValue("POS-DEMO-1"),
    now: vi.fn().mockReturnValue(new Date("2026-12-05T10:00:00Z")),
  };
  return { deps, state, tx };
}

beforeEach(() => vi.clearAllMocks());

describe("offline replay contract", () => {
  it("accepts origin offline_replay with occurred_at and keeps old requests valid", () => {
    expect(parsePosCheckoutRequest(contractRequest())).not.toHaveProperty("origin");
    expect(parsePosCheckoutRequest({ ...contractRequest(), origin: "offline_replay", occurred_at: "2026-12-05T08:00:00Z" }))
      .toMatchObject({ origin: "offline_replay" });
  });

  it("requires occurred_at exactly when the request is an offline replay", () => {
    expect(() => parsePosCheckoutRequest({ ...contractRequest(), origin: "offline_replay" })).toThrow(/occurred_at/);
    expect(() => parsePosCheckoutRequest({ ...contractRequest(), occurred_at: "2026-12-05T08:00:00Z" })).toThrow(/occurred_at/);
  });

  it("does not let an exchange replacement claim to be an offline replay", () => {
    expect(() => parsePosExchangeRequest({
      idempotency_key: "exchange-1", store_id: "store-1", original_order_id: "order-1",
      return_items: [{ order_item_id: "item-1", quantity: 1, restock: true }],
      replacement: { ...contractRequest(), origin: "offline_replay", occurred_at: "2026-12-05T08:00:00Z" },
      difference_payment: [], approval_token: null,
    })).toThrow();
  });
});

describe("offline replay checkout", () => {
  it("still rolls back a counter sale that stock cannot cover", async () => {
    const { deps, state } = dependencies([{ id: "local", storeId: "store-1", stock: 1 }]);
    await expect(posCheckout(checkoutInput(), deps as never)).rejects.toMatchObject({ code: "INSUFFICIENT_INVENTORY" });
    expect(deps.insertTimeline).not.toHaveBeenCalled();
    expect(state.rows[0].stock).toBe(1);
  });

  it("records an oversold offline sale with its payment, takes stock negative and opens a shortfall task", async () => {
    const { deps, state, tx } = dependencies([{ id: "local", storeId: "store-1", stock: 1 }]);
    const order = await posCheckout(checkoutInput({ origin: "offline_replay", occurred_at: "2026-12-05T08:00:00Z" }), deps as never);

    expect(order).toMatchObject({ status: "completed", financial_status: "paid", total: "30.00" });
    expect(deps.insertOrder).toHaveBeenCalledTimes(1);
    expect(deps.recordOrderPayment).toHaveBeenCalledWith(expect.objectContaining({ amount: "30.00" }), tx);
    expect(state.rows[0].stock).toBe(-2);
    expect(state.allocations.reduce((sum, a) => sum + a.quantity, 0)).toBe(3);
    expect(deps.recordInventoryShortfall).toHaveBeenCalledWith(expect.objectContaining({
      orderNo: "POS-DEMO-1", sku: "DEMO-MUG", quantity: 3, shortfall: 2, ledgerRowMissing: false,
      occurredAt: "2026-12-05T08:00:00Z", staffId: "staff-1",
    }), tx);
    expect(deps.enqueueAuditEvent).toHaveBeenCalledWith(tx, expect.objectContaining({
      payload: expect.objectContaining({ origin: "offline_replay", shortfalls: [{ product_id: "product-1", variant_id: null, shortfall: 2 }] }),
    }));
  });

  it("opens no task when stock covered the offline sale", async () => {
    const { deps, state } = dependencies([{ id: "local", storeId: "store-1", stock: 5 }]);
    await posCheckout(checkoutInput({ origin: "offline_replay", occurred_at: "2026-12-05T08:00:00Z" }), deps as never);
    expect(state.rows[0].stock).toBe(2);
    expect(deps.recordInventoryShortfall).not.toHaveBeenCalled();
  });

  it("flags a shortfall it could not put on any ledger row", async () => {
    const { deps } = dependencies([]);
    await posCheckout(checkoutInput({ origin: "offline_replay", occurred_at: "2026-12-05T08:00:00Z" }), deps as never);
    expect(deps.recordInventoryShortfall).toHaveBeenCalledWith(expect.objectContaining({ shortfall: 3, ledgerRowMissing: true }), expect.anything());
  });

  it("hashes a timed-out counter attempt and its offline replay identically", async () => {
    const first = dependencies([{ id: "local", storeId: "store-1", stock: 5 }]);
    await posCheckout(checkoutInput(), first.deps as never);
    const replay = dependencies([{ id: "local", storeId: "store-1", stock: 5 }]);
    await posCheckout(checkoutInput({ origin: "offline_replay", occurred_at: "2026-12-05T08:00:00Z" }), replay.deps as never);
    expect(replay.deps.runIdempotent.mock.calls[0][0].requestHash).toBe(first.deps.runIdempotent.mock.calls[0][0].requestHash);
  });

  it("rejects an offline replay dated in the future", async () => {
    const { deps } = dependencies([{ id: "local", storeId: "store-1", stock: 5 }]);
    await expect(posCheckout(checkoutInput({ origin: "offline_replay", occurred_at: "2026-12-05T11:00:00Z" }), deps as never))
      .rejects.toMatchObject({ code: "CHECKOUT_REQUEST_INVALID", status: 400 });
    expect(deps.transaction).not.toHaveBeenCalled();
  });
});

describe("refund after an oversold offline sale", () => {
  it("restores the negative row it was taken from", async () => {
    const { repository, state } = ledger([{ id: "local", storeId: "store-1", stock: 1 }]);
    const line = { productId: "product-1", variantId: null, productType: "physical", title: "Demo Mug", quantity: 3 };
    await allocateInventory({ storeId: "store-1", lines: [line], operatorId: "s", referenceType: "order", referenceId: "order-1", note: "", allowShortfall: true }, repository, {} as never);
    expect(state.rows[0].stock).toBe(-2);
    await restoreInventory({ originalOrderId: "order-1", storeId: "store-1", lines: [line], operatorId: "s", referenceType: "refund", referenceId: "refund-1", note: "" }, repository, {} as never);
    expect(state.rows[0].stock).toBe(1);
  });
});
