import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { assertQuoteEligibleForImmediateOrder } from "@/services/admin/purchase-order-service";
import { parseInvoiceDateInput } from "@/services/admin/supplier-invoice-service";
import { API_MESSAGES } from "@/lib/api-messages";

const r = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("Audit Round 3 — P1 & P2 unit & wiring tests", () => {
  describe("P1-1: PO single currency & quote effective_from enforcement", () => {
    const now = new Date("2026-12-02T12:00:00Z");

    it("rejects future effective_from quotes (e.g. 2030) for immediate ordering", () => {
      expect(() =>
        assertQuoteEligibleForImmediateOrder(
          {
            is_active: true,
            effective_from: "2030-01-01T00:00:00Z",
            currency: "MZN",
          },
          "MZN",
          null,
          now,
        ),
      ).toThrowError(API_MESSAGES.poQuoteNotEffective);
    });

    it("rejects inactive supplier quotes", () => {
      expect(() =>
        assertQuoteEligibleForImmediateOrder(
          {
            is_active: false,
            effective_from: "2026-01-01T00:00:00Z",
            currency: "MZN",
          },
          "MZN",
          null,
          now,
        ),
      ).toThrowError(API_MESSAGES.poQuoteInactive);
    });

    it("rejects mixing USD quote into an MZN PO and rejects caller overriding quote currency", () => {
      expect(() =>
        assertQuoteEligibleForImmediateOrder(
          {
            is_active: true,
            effective_from: "2026-01-01T00:00:00Z",
            currency: "USD",
          },
          "MZN",
          null,
          now,
        ),
      ).toThrowError(API_MESSAGES.poCurrencyMismatch);

      expect(() =>
        assertQuoteEligibleForImmediateOrder(
          {
            is_active: true,
            effective_from: "2026-01-01T00:00:00Z",
            currency: "MZN",
          },
          "MZN",
          "USD",
          now,
        ),
      ).toThrowError(API_MESSAGES.poCurrencyMismatch);
    });

    it("accepts active effective quotes matching the PO currency", () => {
      expect(
        assertQuoteEligibleForImmediateOrder(
          {
            is_active: true,
            effective_from: "2026-12-02T08:00:00Z",
            currency: "usd",
          },
          "USD",
          "USD",
          now,
        ),
      ).toBe("USD");
    });

    it("enforces split-order warning & disables ineffective quotes in admin UI", () => {
      const poPage = r("src/app/admin/purchase-orders/page.tsx");
      const supPage = r("src/app/admin/suppliers/[id]/page.tsx");
      expect(poPage).toContain('t("po.currency_mismatch_split_hint")');
      expect(poPage).toContain('t("po.quote_not_effective_hint")');
      expect(supPage).toContain("q.is_effective === false");
      expect(supPage).toContain('t("po.quote_not_effective_hint")');
    });
  });

  describe("P1-2: Supplier financials store scoping & receipt ownership", () => {
    it("wires resolveStaffStoreScope across all supplier & invoice routes", () => {
      for (const rel of [
        "src/app/api/admin/suppliers/route.ts",
        "src/app/api/admin/suppliers/[id]/route.ts",
        "src/app/api/admin/suppliers/[id]/reconciliation/route.ts",
        "src/app/api/admin/supplier-invoices/route.ts",
        "src/app/api/admin/supplier-invoices/[id]/route.ts",
        "src/app/api/admin/supplier-invoices/export/route.ts",
      ]) {
        expect(r(rel)).toContain("resolveStaffStoreScope");
      }
      expect(r("src/services/admin/purchase-receipt-service.ts")).toContain(
        "resolveAndValidateReceiptLocationWithTx",
      );
    });
  });

  describe("P2-1: Supplier invoice_date parsing and UI input", () => {
    it("parses backdated YYYY-MM-DD invoice dates accurately and rejects invalid dates", () => {
      const fallback = new Date("2026-12-02T10:00:00Z");
      expect(parseInvoiceDateInput("2026-11-30", fallback).toISOString()).toBe(
        "2026-11-30T00:00:00.000Z",
      );
      expect(parseInvoiceDateInput("", fallback)).toBe(fallback);
      expect(() => parseInvoiceDateInput("not-a-date", fallback)).toThrowError(
        API_MESSAGES.supplierInvoiceDateInvalid,
      );
    });

    it("renders invoice_date input and sends invoice_date in suppliers/[id]/page.tsx", () => {
      const supPage = r("src/app/admin/suppliers/[id]/page.tsx");
      expect(supPage).toContain('t("recon.invoice_date")');
      expect(supPage).toContain("invoice_date: invoiceDate || undefined");
    });
  });

  describe("P2-2: Abandoned cart collation resilience", () => {
    it("uses explicit COLLATE utf8mb4_unicode_ci when joining orders, order_timeline, and abandoned_carts", () => {
      const ac = r("src/services/notifications/abandoned-cart-service.ts");
      expect(ac).toContain("t.order_id COLLATE utf8mb4_unicode_ci = o.id COLLATE utf8mb4_unicode_ci");
      expect(ac).toContain("o.user_id COLLATE utf8mb4_unicode_ci");
    });
  });
});
