import { describe, expect, it } from "vitest";
import { renderEmailTemplate } from "../email-messages";

describe("renderEmailTemplate", () => {
  it("replaces {{variable}} placeholders and drops missing keys", () => {
    expect(
      renderEmailTemplate("Order {{ order_no }} total {{amount}} {{missing}}", {
        order_no: "ORD-100",
        amount: "49.90",
      }),
    ).toBe("Order ORD-100 total 49.90 ");
  });

  it("escapes HTML values when escapeHtml is enabled", () => {
    expect(
      renderEmailTemplate("<p>Items: {{items}}</p>", { items: "<script>x</script>" }, { escapeHtml: true }),
    ).toBe("<p>Items: &lt;script&gt;x&lt;/script&gt;</p>");
  });
});
