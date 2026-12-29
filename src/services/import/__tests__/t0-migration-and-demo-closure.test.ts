import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { validateOrders, validateProducts } from "@/services/import/validator";
import { resolveImportedOrderLineItem, type LoadedOrderCatalog } from "@/services/import/source-mapping";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("T0 migration, ops-health, and unified Demo Mode closure", () => {
  it("accepts 0.00 gift variants and SKU-only Shopify order line items while rejecting missing or ambiguous SKUs", () => {
    const prodErrors = validateProducts({
      source: "shopify",
      source_store: "demo.myshopify.com",
      schema_version: "1",
      records: [
        {
          source_id: "gift-prod-1",
          title: "Free Gift Tote",
          variants: [
            { source_id: "gift-v-0", sku: "GIFT-ZERO", price: "0.00", inventory_quantity: 50 },
            { source_id: "gift-v-neg", sku: "BAD-NEG", price: "-1.00", inventory_quantity: 1 },
          ],
        },
      ],
    });
    expect(prodErrors).toHaveLength(1);
    expect(prodErrors[0]?.field).toBe("variants[1].price");

    const orderErrors = validateOrders({
      source: "shopify",
      source_store: "demo.myshopify.com",
      schema_version: "1",
      records: [
        {
          source_id: "ord-sku-ok",
          order_number: "#1001",
          total_price: "25.00",
          shipping_price: "5.00",
          line_items: [
            { product_source_id: null, variant_source_id: null, sku: "GIFT-ZERO", title: "Gift", quantity: 1, price: "0.00" },
          ],
        },
        {
          source_id: "ord-no-ref",
          order_number: "#1002",
          total_price: "10.00",
          line_items: [
            { product_source_id: null, variant_source_id: null, sku: "", title: "Orphan", quantity: 1, price: "10.00" },
          ],
        },
      ],
    });
    expect(orderErrors).toHaveLength(1);
    expect(orderErrors[0]).toMatchObject({
      record_index: 1,
      source_id: "ord-no-ref",
      code: "MISSING_REFERENCE",
      field: "line_items[0].sku",
    });

    const catalog: LoadedOrderCatalog = {
      products: new Map([["p-1", { sourceId: "p-1", id: "local-p-1", type: "physical" }]]),
      variants: new Map(),
      variantsBySku: new Map([
        ["GIFT-ZERO", [{ id: "local-v-0", productId: "local-p-1", productType: "physical", sku: "GIFT-ZERO" }]],
        [
          "DUP-SKU",
          [
            { id: "local-v-a", productId: "local-p-1", productType: "physical", sku: "DUP-SKU" },
            { id: "local-v-b", productId: "local-p-2", productType: "physical", sku: "DUP-SKU" },
          ],
        ],
      ]),
    };

    expect(resolveImportedOrderLineItem({ sku: "GIFT-ZERO" }, catalog)).toEqual({
      ok: true,
      productId: "local-p-1",
      productType: "physical",
      variantId: "local-v-0",
    });
    expect(resolveImportedOrderLineItem({ sku: "UNKNOWN-SKU" }, catalog)).toMatchObject({
      ok: false,
      field: "sku",
    });
    expect(resolveImportedOrderLineItem({ sku: "DUP-SKU" }, catalog)).toMatchObject({
      ok: false,
      field: "sku",
    });
  });

  it("queries email_logs with queued/failed counts in GET /api/admin/ops-health", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DB_HOST", "db.internal");
    const executedSql: string[] = [];

    vi.doMock("@/config/constants", () => ({ IS_DEMO_MODE: false }));
    vi.doMock("@/services/auth/auth-middleware", async () => {
      const actual = await vi.importActual<typeof import("@/services/auth/auth-middleware")>(
        "@/services/auth/auth-middleware",
      );
      return {
        ...actual,
        requireStaffRole: vi.fn(async () => undefined),
      };
    });
    vi.doMock("@/lib/db", () => ({
      db: {
        $client: {
          execute: vi.fn(async (sql: string) => {
            executedSql.push(sql);
            if (sql.includes("FROM email_logs")) {
              return [[
                { status: "queued", cnt: 4 },
                { status: "sent", cnt: 19 },
                { status: "failed", cnt: 2 },
              ]];
            }
            return [[{ status: "pending", cnt: 1 }]];
          }),
        },
      },
    }));

    const { GET } = await import("@/app/api/admin/ops-health/route");
    const res = await GET(new NextRequest("http://localhost/api/admin/ops-health"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(executedSql.some((s) => s.includes("FROM email_logs"))).toBe(true);
    expect(executedSql.some((s) => s.includes("email_outbox"))).toBe(false);
    expect(body.data.emailOutbox).toEqual({ pending: 4, sent: 19, failed: 2 });
    expect(body.data.posOutbox).toEqual({ pending: 1, processed: 0, failed: 0 });
  });

  it("unifies globalThis.__globaltradeDemoStore across admin edits, multi-batch SKU-only imports, storefront views, and 501 DEMO_MODE_READ_ONLY", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DB_HOST", "");
    delete (globalThis as { __globaltradeDemoStore?: unknown }).__globaltradeDemoStore;

    const {
      demoCreateImportSession,
      demoGetImportSessionDetail,
      demoReceiveImportCustomers,
      demoReceiveImportOrders,
      demoReceiveImportProducts,
      demoUpdateAdminProduct,
    } = await import("@/lib/demo/admin-runtime");
    const { demoProduct } = await import("@/lib/demo/catalog");
    const { demoListOrders } = await import("@/lib/demo/commerce");
    const { getDb } = await import("@/lib/db");
    const { errorResponse } = await import("@/services/auth/auth-middleware");
    const { posApiErrorResponse } = await import("@/services/admin/pos-api-response");

    // 1. Admin product update reflects immediately in storefront demoProduct()
    demoUpdateAdminProduct("prod-1", { title: "Unified Storefront Title", price: "333.00" });
    expect(demoProduct("prod-1")?.title).toBe("Unified Storefront Title");
    expect(demoProduct("prod-1")?.price).toBe("333.00");

    // 2. Multi-batch import into single session resolves 0.00 gift + SKU-only orders and populates demoStore
    const sess = demoCreateImportSession({
      source: "shopify",
      source_store: "bridge.myshopify.com",
      expected_jobs: ["products"],
      customer_link_strategy: "auto_create_user",
    });
    const pRes = demoReceiveImportProducts(sess.session_id, {
      source: "shopify",
      source_store: "bridge.myshopify.com",
      schema_version: "1",
      records: [
        {
          source_id: "sp-1",
          title: "Imported Mug",
          variants: [
            { source_id: "sv-1", sku: "MUG-01", price: "15.00", inventory_quantity: 20 },
            { source_id: "sv-gift", sku: "GIFT-00", price: "0.00", inventory_quantity: 100 },
          ],
        },
      ],
    });
    expect(pRes.ok).toBe(true);

    const cRes = demoReceiveImportCustomers(sess.session_id, {
      source: "shopify",
      source_store: "bridge.myshopify.com",
      schema_version: "1",
      records: [{ source_id: "sc-1", email: "buyer@bridge.test", first_name: "Mia" }],
    });
    expect(cRes.ok).toBe(true);

    const oBatch1 = demoReceiveImportOrders(sess.session_id, {
      source: "shopify",
      source_store: "bridge.myshopify.com",
      schema_version: "1",
      records: [
        {
          source_id: "so-1",
          order_number: "#9001",
          customer_source_id: "sc-1",
          email: "buyer@bridge.test",
          financial_status: "paid",
          currency: "USD",
          total_price: "21.50",
          shipping_price: "6.50",
          line_items: [
            { product_source_id: null, sku: "MUG-01", title: "Imported Mug", quantity: 1, price: "15.00" },
            { product_source_id: null, sku: "GIFT-00", title: "Free Gift", quantity: 1, price: "0.00" },
          ],
        },
      ],
    });
    const oBatch2 = demoReceiveImportOrders(
      sess.session_id,
      {
        source: "shopify",
        source_store: "bridge.myshopify.com",
        schema_version: "1",
        records: [
          {
            source_id: "so-2",
            order_number: "#9002",
            customer_source_id: "sc-1",
            email: "buyer@bridge.test",
            financial_status: "paid",
            currency: "USD",
            total_price: "15.00",
            shipping_price: "0.00",
            line_items: [
              { product_source_id: null, sku: "MUG-01", title: "Imported Mug", quantity: 1, price: "15.00" },
            ],
          },
        ],
      },
      { append: true, offset: 1 },
    );
    expect(oBatch1.ok).toBe(true);
    expect(oBatch2.ok).toBe(true);

    const detail = demoGetImportSessionDetail(sess.session_id);
    expect(detail.status).toBe("completed");
    expect(detail.reconciliation?.completed).toBe(true);
    expect(detail.jobs.find((j) => j.job_type === "orders")).toMatchObject({
      total_rows: 2,
      success_rows: 2,
      failed_rows: 0,
    });

    const importedOrder = demoListOrders().find((o) => o.order_no === "#9001");
    expect(importedOrder).toMatchObject({
      source: "shopify",
      shipping_cost: "6.50",
      total_amount: "21.50",
    });

    // 3. Unimplemented DB routes cleanly throw DemoModeReadOnlyError -> HTTP 501 DEMO_MODE_READ_ONLY
    let dbErr: unknown;
    try {
      getDb();
    } catch (err) {
      dbErr = err;
    }
    const std501 = errorResponse(dbErr);
    expect(std501.status).toBe(501);
    expect(await std501.json()).toMatchObject({
      error: { code: "DEMO_MODE_READ_ONLY", retryable: false },
    });

    const pos501 = posApiErrorResponse(dbErr);
    expect(pos501.status).toBe(501);
    expect(await pos501.json()).toMatchObject({
      error: { code: "DEMO_MODE_READ_ONLY", retryable: false },
    });
  });
});
