import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  allocateInvoiceLineAcceptedQty,
  groupReconciliationByCurrency,
} from "@/services/admin/supplier-invoice-service";
import { evaluateSupplierQuotesComparison } from "@/services/admin/supplier-sourcing-service";
import { sanitizeSavedViewFilters } from "@/services/admin/product-bulk-service";
import { sanitizePublicProduct } from "@/services/products/product-service";
import { sanitizePublicVariant } from "@/services/products/variant-service";
import { assertCanAccessOrder } from "@/services/admin/staff-store-scope";
import { parsePayPalOrderVerification } from "@/services/payment/paypal-provider";

const r = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("Audit Round 2 — P1 & P2 & Security fixes", () => {
  describe("P1 #1: Web PO mandatory independent approval & store scoping", () => {
    it("unconditionally enforces approval_token and non-self approval in purchase-receipt-service", () => {
      const receiptSvc = r("src/services/admin/purchase-receipt-service.ts");
      expect(existsSync(resolve(process.cwd(), "src/app/api/admin/purchase-orders/[id]/approval/route.ts"))).toBe(true);
      expect(receiptSvc).toContain("listWebBatchReceiptApprovers");
      expect(receiptSvc).toContain("issueWebBatchReceiptApproval");
      expect(receiptSvc).toContain("assertPoStoreScope");
      expect(receiptSvc).toContain("if (!approvalToken)");
      expect(receiptSvc).toContain("canSelfReceiveWithTx");
      expect(receiptSvc).toContain("else if (!approvalScopeId)");
      expect(receiptSvc).toContain("throw new ForbiddenError(API_MESSAGES.poApproverRequired)");
      expect(receiptSvc).toContain("if (consumedApprover === receiverStaff.id)");
    });

    it("enforces resolveStaffStoreScope across all purchase order API routes", () => {
      for (const path of [
        "src/app/api/admin/purchase-orders/route.ts",
        "src/app/api/admin/purchase-orders/[id]/route.ts",
        "src/app/api/admin/purchase-orders/[id]/receive/route.ts",
        "src/app/api/admin/purchase-orders/[id]/approval/route.ts",
        "src/app/api/admin/purchase-orders/export/route.ts",
      ]) {
        expect(r(path)).toContain("resolveStaffStoreScope");
      }
    });
  });

  describe("P1 #2: Split-invoice allocation & per-currency reconciliation", () => {
    it("allocates cumulative PO accepted qty across two split 12-unit invoices without false -1200 variance", () => {
      const poAcceptedQty = 24;
      const firstAlloc = allocateInvoiceLineAcceptedQty({
        billedQty: 12,
        poAcceptedQty,
        priorAllocatedAcceptedQty: 0,
      });
      expect(firstAlloc).toBe(12);

      const secondAlloc = allocateInvoiceLineAcceptedQty({
        billedQty: 12,
        poAcceptedQty,
        priorAllocatedAcceptedQty: firstAlloc,
      });
      expect(secondAlloc).toBe(12);

      // Third overbilled invoice receives 0 remaining accepted units
      const thirdAlloc = allocateInvoiceLineAcceptedQty({
        billedQty: 5,
        poAcceptedQty,
        priorAllocatedAcceptedQty: firstAlloc + secondAlloc,
      });
      expect(thirdAlloc).toBe(0);
    });

    it("keeps 23 accepted vs 24 billed variance at +100.00 when damaged qty is 1", () => {
      const alloc = allocateInvoiceLineAcceptedQty({
        billedQty: 24,
        poAcceptedQty: 23,
        priorAllocatedAcceptedQty: 0,
      });
      expect(alloc).toBe(23);
      expect(24 * 100 - alloc * 100).toBe(100);
    });

    it("never sums MZN and USD amounts into a single scalar figure", () => {
      const groups = groupReconciliationByCurrency({
        poItems: [
          { currency: "MZN", ordered_qty: 48, received_qty: 48, rejected_qty: 0, unit_cost: "100.00" },
          { currency: "USD", ordered_qty: 2, received_qty: 2, rejected_qty: 0, unit_cost: "10.00" },
        ],
        invoices: [
          { currency: "MZN", billed_total: "4800.00", accepted_value: "4800.00", variance_amount: "0.00", status: "matched" },
          { currency: "USD", billed_total: "20.00", accepted_value: "20.00", variance_amount: "0.00", status: "matched" },
        ],
      });

      expect(groups).toHaveLength(2);
      const mzn = groups.find((g) => g.currency === "MZN");
      const usd = groups.find((g) => g.currency === "USD");
      expect(mzn?.total_billed_value).toBe("4800.00");
      expect(usd?.total_billed_value).toBe("20.00");
      expect(groups.some((g) => g.total_billed_value === "4820.00")).toBe(false);
    });
  });

  describe("P1 #3: Supplier quote effective_from and per-currency ranking", () => {
    it("excludes future effective_from quotes from current lowest calculation and compares within currency", () => {
      const now = new Date("2026-12-02T12:00:00Z");
      const res = evaluateSupplierQuotesComparison(
        [
          {
            id: "q-future-cheap",
            variant_id: "v1",
            currency: "MZN",
            base_unit_price: 10,
            effective_from: "2030-01-01T00:00:00Z",
            is_preferred: false,
            is_active: true,
            supplier_is_active: true,
          },
          {
            id: "q-mzn-now",
            variant_id: "v1",
            currency: "MZN",
            base_unit_price: 100,
            effective_from: "2026-01-01T00:00:00Z",
            is_preferred: true,
            is_active: true,
            supplier_is_active: true,
          },
          {
            id: "q-usd-now",
            variant_id: "v1",
            currency: "USD",
            base_unit_price: 20,
            effective_from: "2026-01-01T00:00:00Z",
            is_preferred: false,
            is_active: true,
            supplier_is_active: true,
          },
        ],
        now,
      );

      const qFuture = res.quotes.find((q) => q.id === "q-future-cheap");
      const qMzn = res.quotes.find((q) => q.id === "q-mzn-now");
      const qUsd = res.quotes.find((q) => q.id === "q-usd-now");

      expect(qFuture?.is_effective).toBe(false);
      expect(qFuture?.is_lowest_price).toBe(false);
      expect(qMzn?.is_effective).toBe(true);
      expect(qMzn?.is_lowest_price).toBe(true);
      expect(qUsd?.is_effective).toBe(true);
      expect(qUsd?.is_lowest_price).toBe(true);
      expect(res.has_multiple_currencies).toBe(true);
      expect(res.lowest_quote_id).toBeNull();
      expect(res.lowest_base_unit_price).toBeNull();
      expect(res.lowest_by_currency).toHaveLength(2);
    });
  });

  describe("P2 #4 & #5: Unlimited matching batch selection, saved views, PO draft UI, recon dates", () => {
    it("removes the 5,000 cap via batched queries and chunks bulk DB mutations", () => {
      const bulkSvc = r("src/services/admin/product-bulk-service.ts");
      const prodSvc = r("src/services/admin/products-service.ts");
      expect(bulkSvc).toContain("fetchAllMatchingRowsInBatches");
      expect(bulkSvc).not.toContain("LIMIT 5000");
      expect(prodSvc).toContain("chunkIds(uniqueIds, 500)");
    });

    it("preserves category_id and supplier_id in SavedViewFilters while omitting empty/all values", () => {
      const filters = sanitizeSavedViewFilters({
        granularity: "sku",
        category_id: "cat-hardware",
        supplier_id: "sup-abc",
        type: "all",
        status: "",
      });
      expect(filters).toEqual({
        granularity: "sku",
        category_id: "cat-hardware",
        supplier_id: "sup-abc",
      });
    });

    it("exposes Draft PO Edit UI and date range filters on supplier reconciliation & CSV export", () => {
      const poPage = r("src/app/admin/purchase-orders/[id]/page.tsx");
      const supPage = r("src/app/admin/suppliers/[id]/page.tsx");
      const reconRoute = r("src/app/api/admin/suppliers/[id]/reconciliation/route.ts");
      const exportRoute = r("src/app/api/admin/supplier-invoices/export/route.ts");

      expect(poPage).toContain("submitEditDraft");
      expect(poPage).toContain("PUT");
      expect(supPage).toContain("reconFrom");
      expect(supPage).toContain("reconTo");
      expect(reconRoute).toContain('sp.get("from")');
      expect(exportRoute).toContain('sp.get("to")');
    });
  });

  describe("Sec #1–#4: Public cost stripping, order/search scoping, wallet tx, PayPal capture authority", () => {
    it("strips cost_price, seller_id, and variant cost via sanitization helpers", () => {
      const safeProd = sanitizePublicProduct({
        id: "p1",
        title: "Jacket",
        price: "200.00",
        cost_price: "95.00",
        seller_id: "seller-internal",
      });
      expect("cost_price" in safeProd).toBe(false);
      expect("seller_id" in safeProd).toBe(false);
      expect(safeProd.price).toBe("200.00");

      const safeVar = sanitizePublicVariant({
        id: "v1",
        sku: "BLUE-XL",
        price: "200.00",
        cost: "95.00",
        stock: 23,
      });
      expect("cost" in safeVar).toBe(false);
      expect(safeVar.price).toBe("200.00");
      expect(safeVar.stock).toBe(23);
    });

    it("enforces order ownership and store scope in assertCanAccessOrder", async () => {
      const lookup = {
        findStaffStoreId: async (staffId: string) =>
          staffId === "st-a" ? "store-a" : staffId === "st-hq" ? null : undefined,
        loadManagerGrant: async () => ({ all: false, sections: ["orders" as const] }),
      };

      // Owner allowed even as regular customer
      await expect(
        assertCanAccessOrder(
          { id: "u1", email: "u1@example.com", role: "customer" },
          { user_id: "u1", store_id: "store-a" },
          lookup,
        ),
      ).resolves.toBeUndefined();

      // Foreign customer (with non-empty role='customer'!) rejected -> fixes !user.role bug
      await expect(
        assertCanAccessOrder(
          { id: "u2", email: "u2@example.com", role: "customer" },
          { user_id: "u1", store_id: "store-a" },
          lookup,
        ),
      ).rejects.toThrow("Unauthorized");

      // Store-A manager allowed for Store-A order, rejected for Store-B or storeless order
      await expect(
        assertCanAccessOrder(
          { id: "m-a", email: "ma@example.com", role: "manager", staffId: "st-a" },
          { user_id: "u1", store_id: "store-a" },
          lookup,
        ),
      ).resolves.toBeUndefined();

      await expect(
        assertCanAccessOrder(
          { id: "m-a", email: "ma@example.com", role: "manager", staffId: "st-a" },
          { user_id: "u1", store_id: "store-b" },
          lookup,
        ),
      ).rejects.toThrow("Unauthorized");

      await expect(
        assertCanAccessOrder(
          { id: "m-a", email: "ma@example.com", role: "manager", staffId: "st-a" },
          { user_id: "u1", store_id: null },
          lookup,
        ),
      ).rejects.toThrow("Unauthorized");

      // HQ Admin allowed across stores
      await expect(
        assertCanAccessOrder(
          { id: "adm", email: "adm@example.com", role: "admin", staffId: "st-hq" },
          { user_id: "u1", store_id: "store-b" },
          lookup,
        ),
      ).resolves.toBeUndefined();
    });

    it("finalizes paidByWallet orders inside the same posTransaction without nesting db.transaction", () => {
      const orderSvc = r("src/services/orders/order-service.ts");
      const createIdx = orderSvc.indexOf("export async function createOrder");
      const cancelIdx = orderSvc.indexOf("export async function cancelUnpaidOrder");
      const createBody = orderSvc.slice(createIdx, cancelIdx);

      expect(createBody).toContain("finalizeOrderPaidInTransaction(tx, orderId");
      expect(createBody).not.toContain("markOrderPaidIfNotAlready(");
    });

    it("sources PayPal verification strictly from COMPLETED captures without order-level amount/status fallback", () => {
      // Case 1: Order says COMPLETED + pu.amount exists, but captures array is empty -> MUST fail!
      const missingCap = parsePayPalOrderVerification(
        {
          id: "PP-1",
          status: "COMPLETED",
          purchase_units: [
            {
              reference_id: "ord-1",
              payments: { captures: [] },
            },
          ],
        },
        "capture",
      );
      expect(missingCap.success).toBe(false);
      expect(missingCap.status).toBe("failed");
      expect(missingCap.captureStatus).toBeUndefined();
      expect(missingCap.amountMinor).toBeUndefined();

      // Case 2: Declined capture followed by COMPLETED capture -> selects the COMPLETED one
      const secondCap = parsePayPalOrderVerification(
        {
          id: "PP-2",
          status: "COMPLETED",
          purchase_units: [
            {
              reference_id: "ord-2",
              payments: {
                captures: [
                  { id: "CAP-FAIL", status: "DECLINED", amount: { value: "99.99", currency_code: "USD" } },
                  { id: "CAP-OK", status: "COMPLETED", amount: { value: "49.99", currency_code: "USD" } },
                ],
              },
            },
          ],
        },
        "verify",
      );
      expect(secondCap.success).toBe(true);
      expect(secondCap.status).toBe("paid");
      expect(secondCap.transactionId).toBe("CAP-OK");
      expect(secondCap.amountMinor).toBe(4999);
      expect(secondCap.currency).toBe("USD");
      expect(secondCap.captureStatus).toBe("COMPLETED");
    });
  });
});
