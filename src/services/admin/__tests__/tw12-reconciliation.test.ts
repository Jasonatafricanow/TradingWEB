import { describe, expect, it } from "vitest";
import { computeInvoiceVarianceSummary } from "../supplier-invoice-service";

describe("TW-12 supplier invoice reconciliation variance calculation", () => {
  it("marks matched when billed total equals accepted value", () => {
    const res = computeInvoiceVarianceSummary({
      billedLines: [{ billed_qty: 24, billed_unit_price: 100 }],
      acceptedLines: [{ accepted_qty: 24, expected_unit_cost: 100 }],
    });
    expect(res).toEqual({
      billedTotal: 2400,
      acceptedValue: 2400,
      varianceAmount: 0,
      status: "matched",
    });
  });

  it("flags 100 MZN pending variance when 24 billed vs 23 accepted at 100 MZN", () => {
    const res = computeInvoiceVarianceSummary({
      billedLines: [{ billed_qty: 24, billed_unit_price: 100 }],
      acceptedLines: [{ accepted_qty: 23, expected_unit_cost: 100 }],
    });
    expect(res).toEqual({
      billedTotal: 2400,
      acceptedValue: 2300,
      varianceAmount: 100,
      status: "pending_review",
    });
  });
});
