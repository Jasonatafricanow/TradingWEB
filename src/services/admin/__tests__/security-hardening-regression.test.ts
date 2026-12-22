import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  user: { id: "user-self", email: "self@example.com", role: "customer" } as {
    id: string;
    email: string;
    role?: string;
    staffId?: string;
  },
  staffStoreId: "store-a" as string | null,
  managerGrant: { all: false, sections: ["pos"] as string[] },
  dbSelectQueue: [] as unknown[][],
  txSelectQueue: [] as unknown[][],
  dbInsertCalls: [] as Array<Record<string, unknown>>,
  dbUpdateCalls: [] as Array<Record<string, unknown>>,
  txInsertCalls: [] as Array<Record<string, unknown>>,
  txUpdateCalls: [] as Array<Record<string, unknown>>,
  executeCalls: [] as Array<{ sql: string; params: unknown[] }>,
  executeResponder: null as null | ((sql: string, params: unknown[]) => unknown),
  createOrderSpy: vi.fn(async (input: Record<string, unknown>) => ({ id: "ord-created", ...input })),
  getOrderSpy: vi.fn(async () => null as Record<string, unknown> | null),
  markOrderPaidSpy: vi.fn(async () => ({ transitioned: true, conflict: false, order: null })),
  aiReplySpy: vi.fn(async () => ({ id: "msg-1" })),
  resolveRedirectSpy: vi.fn(async () => null as { new_path: string; status_code: number } | null),
  notFoundError: Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_NOT_FOUND" }),
}));

function makeQueryChain(queue: unknown[][]) {
  const rows = queue.shift() ?? [];
  const chain: Record<string, unknown> = {
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    for: () => chain,
    limit: () => chain,
    then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
      Promise.resolve(rows).then(onFulfilled, onRejected),
  };
  return chain;
}

function makeTx() {
  return {
    select: vi.fn(() => makeQueryChain(state.txSelectQueue)),
    insert: vi.fn(() => ({
      values: vi.fn(async (values: Record<string, unknown>) => {
        state.txInsertCalls.push(values);
        return [{ affectedRows: 1 }];
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn((values: Record<string, unknown>) => ({
        where: vi.fn(async () => {
          state.txUpdateCalls.push(values);
          return [{ affectedRows: 1 }];
        }),
      })),
    })),
  };
}

vi.mock("@/config/constants", async () => {
  const actual = await vi.importActual<typeof import("@/config/constants")>("@/config/constants");
  return { ...actual, IS_DEMO_MODE: false };
});

vi.mock("@/lib/db", () => ({
  db: {
    $client: {
      execute: vi.fn(async (sql: string, params: unknown[] = []) => {
        state.executeCalls.push({ sql, params });
        if (state.executeResponder) {
          const out = state.executeResponder(sql, params);
          if (out !== undefined) return out;
        }
        if (sql.includes("SELECT store_id FROM staff")) {
          return [[{ store_id: state.staffStoreId }]];
        }
        return [[]];
      }),
    },
    select: vi.fn(() => makeQueryChain(state.dbSelectQueue)),
    insert: vi.fn(() => ({
      values: vi.fn(async (values: Record<string, unknown>) => {
        state.dbInsertCalls.push(values);
        return [{ affectedRows: 1 }];
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn((values: Record<string, unknown>) => ({
        where: vi.fn(async () => {
          state.dbUpdateCalls.push(values);
          return [{ affectedRows: 1 }];
        }),
      })),
    })),
    delete: vi.fn(() => ({
      where: vi.fn(async () => [{ affectedRows: 1 }]),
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

vi.mock("@/services/admin/role-permissions-service", () => ({
  loadManagerGrant: vi.fn(async () => state.managerGrant),
}));

vi.mock("@/services/orders/order-service", async () => {
  const actual = await vi.importActual<typeof import("@/services/orders/order-service")>(
    "@/services/orders/order-service",
  );
  return {
    ...actual,
    createOrder: state.createOrderSpy,
    getOrder: state.getOrderSpy,
    markOrderPaidIfNotAlready: state.markOrderPaidSpy,
  };
});

vi.mock("@/services/notifications/order-notification-service", () => ({
  recordRefundRequestedEvent: vi.fn(async () => undefined),
  sendCustomerOrderEmail: vi.fn(async () => undefined),
  recordDeliveryFailedEvent: vi.fn(async () => undefined),
}));

vi.mock("@/services/admin/audit-service", () => ({
  logAction: vi.fn(async () => undefined),
  logActionSafely: vi.fn(async () => undefined),
}));

vi.mock("@/services/promotions/wallet-service", () => ({
  restoreWalletForOrder: vi.fn(async () => 0),
}));

vi.mock("@/services/promotions/program-settings", () => ({
  getProgramSettings: vi.fn(async () => ({
    wallet: { enabled: true, maxPercent: 100, restoreGraceDays: 30 },
    membership: { enabled: false, stackMode: "best" },
    affiliate: { enabled: false },
  })),
}));

vi.mock("@/services/promotions/commission-ledger", () => ({
  reverseCommissionForRefund: vi.fn(async () => null),
}));

vi.mock("@/services/orders/order-stock-service", () => ({
  restoreInventoryForOrder: vi.fn(async () => undefined),
}));

vi.mock("@/services/orders/order-timeline", () => ({
  addOrderTimeline: vi.fn(async () => undefined),
}));

vi.mock("@/services/chat/chat-service", () => ({
  aiReply: state.aiReplySpy,
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw state.notFoundError;
  },
}));

vi.mock("@/services/admin/redirect-service", async () => {
  const actual = await vi.importActual<typeof import("@/services/admin/redirect-service")>(
    "@/services/admin/redirect-service",
  );
  return {
    ...actual,
    resolveUrlRedirect: state.resolveRedirectSpy,
  };
});

import { sanitizeCreateAddressInput, sanitizeUpdateAddressInput } from "@/services/address-service";
import { isValidProviderPaymentId } from "@/services/payment/payment-validation";
import { PayPalProvider } from "@/services/payment/paypal-provider";
import { StripeProvider } from "@/services/payment/stripe-provider";
import { submitPayPalRefund, submitStripeRefund } from "@/services/admin/refund-service";
import { isPublicIpAddress } from "@/lib/net-ip";
import {
  fetchSafeExternalImage,
  isSafeExternalImageUrl,
  resolveAndValidateExternalHost,
} from "@/services/import/image-mirror-service";
import { assertCanAccessOrder } from "@/services/admin/staff-store-scope";
import { cancelAction } from "@/services/admin/order-actions-service";
import { updateAdminOrder } from "@/services/admin/orders-service";
import { normalizePath } from "@/services/admin/redirect-service";
import { isValidRedirectPath } from "@/services/import/validator";
import { isAuthorizedCronRequest } from "@/lib/cron-auth";
import { resetRateLimitStore } from "@/lib/rate-limit";

const readRepoFile = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimitStore();
  state.user = { id: "user-self", email: "self@example.com", role: "customer" };
  state.staffStoreId = "store-a";
  state.managerGrant = { all: false, sections: ["pos"] };
  state.dbSelectQueue = [];
  state.txSelectQueue = [];
  state.dbInsertCalls = [];
  state.dbUpdateCalls = [];
  state.txInsertCalls = [];
  state.txUpdateCalls = [];
  state.executeCalls = [];
  state.executeResponder = null;
  state.getOrderSpy.mockReset();
  state.resolveRedirectSpy.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetRateLimitStore();
});

describe("Security Hardening Regressions (P1-06..P1-10, P2-17..20, P3)", () => {
  describe("P1-06: Mass assignment / cross-user address injection", () => {
    it("whitelists strictly user-editable address fields and enforces types/lengths", () => {
      const created = sanitizeCreateAddressInput({
        id: "forged-id",
        user_id: "victim-user",
        created_at: "2000-01-01T00:00:00Z",
        first_name: "Injected",
        label: "  Home  ",
        phone: "+258841234567",
        address_line1: "Av. Julius Nyerere 100",
        city: "Maputo",
        is_default: true,
      });
      expect(created).toEqual({
        label: "Home",
        phone: "+258841234567",
        address_line1: "Av. Julius Nyerere 100",
        address_line2: null,
        city: "Maputo",
        state: null,
        zip: null,
        country: "Moz",
        is_default: true,
      });
      expect("id" in created).toBe(false);
      expect("user_id" in created).toBe(false);
      expect("created_at" in created).toBe(false);

      expect(() => sanitizeCreateAddressInput({ address_line1: "x".repeat(201), city: "Maputo" })).toThrow();
      expect(() => sanitizeCreateAddressInput({ address_line1: "123 St", city: "Maputo", is_default: "true" })).toThrow();
      expect(() => sanitizeUpdateAddressInput({ id: "a1", user_id: "victim" })).toThrow();
    });

    it("strips id/user_id/created_at on POST and PUT /api/addresses", async () => {
      const { POST, PUT } = await import("@/app/api/addresses/route");

      state.dbSelectQueue = [[{ id: "server-uuid", user_id: "user-self", address_line1: "123 St", city: "Maputo" }]];
      const postRes = await POST(new NextRequest("http://localhost/api/addresses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: "forged-id",
          user_id: "victim-user",
          created_at: "1999-01-01T00:00:00Z",
          address_line1: "123 St",
          city: "Maputo",
        }),
      }));
      expect(postRes.status).toBe(200);
      expect(state.dbInsertCalls[0]?.user_id).toBe("user-self");
      expect(state.dbInsertCalls[0]?.id).not.toBe("forged-id");
      expect(state.dbInsertCalls[0]).not.toHaveProperty("created_at");

      state.dbSelectQueue = [
        [{ id: "addr-1" }],
        [{ id: "addr-1", user_id: "user-self", city: "Beira" }],
      ];
      const putRes = await PUT(new NextRequest("http://localhost/api/addresses", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: "addr-1",
          user_id: "victim-user",
          created_at: "1999-01-01T00:00:00Z",
          city: "Beira",
        }),
      }));
      expect(putRes.status).toBe(200);
      expect(state.dbUpdateCalls[0]).toEqual({ city: "Beira" });
      expect(state.dbUpdateCalls[0]).not.toHaveProperty("user_id");
      expect(state.dbUpdateCalls[0]).not.toHaveProperty("id");
      expect(state.dbUpdateCalls[0]).not.toHaveProperty("created_at");
    });
  });

  describe("P1-07: PayPal & Stripe API path traversal and paymentId binding", () => {
    it("rejects path traversal and malformed provider payment IDs without calling fetch", async () => {
      for (const bad of [
        "../v1/oauth2/token",
        "PAY12345/../../refund",
        "cs_test_123?expand=foo",
        "cs_test_123#frag",
        "short77",
        "a".repeat(129),
        "has space 1234",
      ]) {
        expect(isValidProviderPaymentId(bad)).toBe(false);
      }
      expect(isValidProviderPaymentId("cs_test_a1B2c3D4e5F6")).toBe(true);
      expect(isValidProviderPaymentId("2VU66195TY0963332")).toBe(true);

      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);

      const pp = new PayPalProvider("cid", "csec", true);
      expect((await pp.verifyPayment("../oauth2/token")).success).toBe(false);
      expect((await pp.capturePayment("abc/../../capture")).success).toBe(false);
      expect((await pp.getCaptureById("cap?x=1&y=2")).success).toBe(false);
      expect((await pp.refund({ paymentId: "../bad", amount: 5, currency: "USD", refundId: "rf-1" })).success).toBe(false);
      await expect(pp.getRefundById("../bad")).rejects.toThrow("Invalid PayPal refund ID");

      const sp = new StripeProvider("pk_test", "sk_test", true);
      expect((await sp.verifyPayment("../charges")).success).toBe(false);
      expect((await sp.refund({ paymentId: "cs_test/../../refunds", amount: 5, refundId: "rf-1" })).success).toBe(false);

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("blocks invalid paymentId, enforces stored order.payment_id match, and encodes orderId in /api/payment/callback", async () => {
      vi.stubEnv("PAYPAL_CLIENT_ID", "cid");
      vi.stubEnv("PAYPAL_CLIENT_SECRET", "csec");
      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);

      const { GET } = await import("@/app/api/payment/callback/route");

      // 1. Traversal paymentId rejected before provider call + order_id URL-encoded
      state.getOrderSpy.mockResolvedValueOnce({
        id: "ord&injected=1",
        total_amount: "50.00",
        currency: "USD",
        payment_status: "unpaid",
        payment_id: "PAYPAL_EXPECTED_01",
      });
      const rBad = await GET(new NextRequest(
        "https://shop.example/api/payment/callback?provider=paypal&order_id=ord%26injected%3D1&token=..%2F..%2Fv1%2Foauth2",
      ));
      expect(rBad.status).toBe(307);
      const locBad = rBad.headers.get("location") || "";
      expect(locBad).toContain("reason=invalid_payment_id");
      expect(locBad).toContain("order_id=ord%26injected%3D1");
      expect(fetchSpy).not.toHaveBeenCalled();

      // 2. Valid format but mismatched against order.payment_id rejected before provider call
      state.getOrderSpy.mockResolvedValueOnce({
        id: "ord-1",
        total_amount: "50.00",
        currency: "USD",
        payment_status: "unpaid",
        payment_id: "PAYPAL_EXPECTED_01",
      });
      const rMismatch = await GET(new NextRequest(
        "https://shop.example/api/payment/callback?provider=paypal&order_id=ord-1&token=PAYPAL_OTHER_99999",
      ));
      expect(rMismatch.status).toBe(307);
      expect(rMismatch.headers.get("location") || "").toContain("reason=payment_id_mismatch");
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe("P1-08: Customer refund TOCTOU & concurrent external payout race + Stripe Idempotency-Key", () => {
    it("runs POST /api/refunds inside a FOR UPDATE transaction validating paid, non-POS, and remaining balance", async () => {
      const { POST } = await import("@/app/api/refunds/route");

      // Unpaid order rejected
      state.txSelectQueue = [[{ id: "o-unpaid", user_id: "user-self", source: "web", status: "processing", payment_status: "unpaid", total_amount: "50.00", wallet_amount: "0.00", refunded_total: "0.00" }]];
      const unpaidRes = await POST(new NextRequest("http://localhost/api/refunds", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ order_id: "o-unpaid", reason: "damaged" }),
      }));
      expect(unpaidRes.status).toBe(400);

      // POS order rejected
      state.txSelectQueue = [[{ id: "o-pos", user_id: "user-self", source: "pos", status: "paid", payment_status: "paid", total_amount: "50.00", wallet_amount: "0.00", refunded_total: "0.00" }]];
      const posRes = await POST(new NextRequest("http://localhost/api/refunds", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ order_id: "o-pos", reason: "damaged" }),
      }));
      expect(posRes.status).toBe(409);

      // Existing pending/processing refund exhausting balance rejected with 409
      state.txSelectQueue = [
        [{ id: "o-paid", user_id: "user-self", source: "web", status: "paid", payment_status: "paid", total_amount: "50.00", wallet_amount: "0.00", refunded_total: "0.00" }],
        [{ amount: "30.00", status: "processing" }, { amount: "20.00", status: "pending" }],
      ];
      const overRes = await POST(new NextRequest("http://localhost/api/refunds", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ order_id: "o-paid", reason: "duplicate", amount: "10.00" }),
      }));
      expect(overRes.status).toBe(409);
      expect(state.txInsertCalls).toHaveLength(0);

      // Valid request within remaining balance succeeds inside tx
      state.txSelectQueue = [
        [{ id: "o-paid", user_id: "user-self", source: "web", status: "paid", payment_status: "paid", total_amount: "50.00", wallet_amount: "0.00", refunded_total: "0.00" }],
        [{ amount: "20.00", status: "completed" }],
        [{ id: "rf-new", order_id: "o-paid", amount: "30.00", status: "pending" }],
      ];
      const okRes = await POST(new NextRequest("http://localhost/api/refunds", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ order_id: "o-paid", reason: "partial", amount: "30.00" }),
      }));
      expect(okRes.status).toBe(200);
      expect(state.txInsertCalls[0]).toMatchObject({ order_id: "o-paid", amount: "30.00", status: "pending" });
    });

    it("blocks concurrent PayPal/Stripe payout when other processing/approved refunds exceed order total and sends Stripe Idempotency-Key", async () => {
      vi.stubEnv("PAYPAL_CLIENT_ID", "cid");
      vi.stubEnv("PAYPAL_CLIENT_SECRET", "csec");
      vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_123");

      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);

      // PayPal: order total $20, refunded_total $0, another refund $15 is processing -> submitting $10 must fail with 409!
      const ppRefund = { id: "rf-pp-2", order_id: "ord-pp", amount: "10.00", status: "approved", reason: "r2" };
      const ppOrder = { id: "ord-pp", order_no: "ORD-PP", source: "web", payment_method: "paypal", payment_id: "CAP_VALID_123456", total_amount: "20.00", refunded_total: "0.00", currency: "USD" };
      state.txSelectQueue = [
        [ppRefund],
        [ppOrder],
        [ppRefund],
        [{ id: "rf-pp-1", amount: "15.00", status: "processing" }],
      ];
      await expect(submitPayPalRefund("rf-pp-2", "admin-1")).rejects.toMatchObject({ code: "REFUND_EXCEEDS_TOTAL", status: 409 });
      expect(fetchSpy).not.toHaveBeenCalled();

      // Stripe: order total $20, another refund $15 is approved -> submitting $10 must fail with 409!
      const stRefund = { id: "rf-st-2", order_id: "ord-st", amount: "10.00", status: "approved", reason: "r2" };
      const stOrder = { id: "ord-st", order_no: "ORD-ST", source: "web", payment_method: "stripe", payment_id: "pi_valid_12345678", total_amount: "20.00", refunded_total: "0.00", currency: "USD" };
      state.txSelectQueue = [
        [stRefund],
        [stOrder],
        [stRefund],
        [{ id: "rf-st-1", amount: "15.00", status: "approved" }],
      ];
      await expect(submitStripeRefund("rf-st-2", "admin-1")).rejects.toMatchObject({ code: "REFUND_EXCEEDS_TOTAL", status: 409 });
      expect(fetchSpy).not.toHaveBeenCalled();

      // StripeProvider.refund sends Idempotency-Key: refund-<refundId>
      fetchSpy.mockResolvedValueOnce({
        json: async () => ({ id: "re_12345678", status: "succeeded" }),
      });
      const sp = new StripeProvider("pk_test", "sk_test", true);
      const stRes = await sp.refund({ paymentId: "pi_valid_12345678", amount: 12.5, refundId: "rf-idem-42" });
      expect(stRes.success).toBe(true);
      expect(fetchSpy).toHaveBeenCalledWith(
        "https://api.stripe.com/v1/refunds",
        expect.objectContaining({
          headers: expect.objectContaining({
            "Idempotency-Key": "refund-rf-idem-42",
          }),
        }),
      );
    });
  });

  describe("P1-09: Image mirror SSRF bypasses, DNS rebinding, redirects, and streaming size bound", () => {
    it("blocks all non-public IPv4/IPv6 ranges including bracketed and IPv4-mapped IPv6", () => {
      for (const blocked of [
        "127.0.0.1", "127.255.255.254", "0.0.0.0", "0.1.2.3",
        "10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.1",
        "169.254.169.254", "100.64.0.1", "100.127.255.254",
        "::1", "[::1]", "::", "[::]", "fe80::1", "[fe80::1]",
        "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "[::ffff:169.254.169.254]", "::ffff:7f00:1",
      ]) {
        expect(isPublicIpAddress(blocked), `expected ${blocked} to be blocked`).toBe(false);
      }
      expect(isPublicIpAddress("93.184.216.34")).toBe(true);
      expect(isPublicIpAddress("1.1.1.1")).toBe(true);
      expect(isPublicIpAddress("2606:4700:4700::1111")).toBe(true);

      vi.stubEnv("IMAGE_ALLOWED_HOSTS", "[::1],127.0.0.1,169.254.169.254,100.64.0.1");
      expect(isSafeExternalImageUrl("https://[::1]/a.png")).toBe(false);
      expect(isSafeExternalImageUrl("https://127.0.0.1/a.png")).toBe(false);
      expect(isSafeExternalImageUrl("https://169.254.169.254/latest/meta-data")).toBe(false);
      expect(isSafeExternalImageUrl("https://100.64.0.1/a.png")).toBe(false);
      expect(isSafeExternalImageUrl("https://cdn.shopify.com/product.jpg")).toBe(true);
    });

    it("rejects DNS returning any non-public IP, blocks unsafe or >3 redirects, and aborts oversized streams", async () => {
      await expect(
        resolveAndValidateExternalHost("cdn.shopify.com", async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "169.254.169.254", family: 4 },
        ]),
      ).rejects.toThrow("non-public");

      const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

      // Redirect to loopback is blocked before fetching loopback
      const redirectFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(init?.redirect).toBe("manual");
        if (String(url).includes("cdn.shopify.com")) {
          return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } });
        }
        throw new Error("Should never fetch redirect target");
      });
      await expect(
        fetchSafeExternalImage("https://cdn.shopify.com/start.jpg", {
          fetcher: redirectFetch as typeof fetch,
          lookupFn: publicLookup,
        }),
      ).rejects.toThrow("Blocked external image URL");
      expect(redirectFetch).toHaveBeenCalledTimes(1);

      // More than 3 redirects fails
      const loopFetch = vi.fn(async () =>
        new Response(null, { status: 302, headers: { location: "https://cdn.shopify.com/next.jpg" } }),
      );
      await expect(
        fetchSafeExternalImage("https://cdn.shopify.com/0.jpg", {
          fetcher: loopFetch as typeof fetch,
          lookupFn: publicLookup,
        }),
      ).rejects.toThrow("Too many redirects");
      expect(loopFetch).toHaveBeenCalledTimes(4); // initial + 3 redirects

      // Streaming body exceeding maxBytes aborts immediately without buffering remaining chunks
      let chunksEmitted = 0;
      const oversizedStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksEmitted += 1;
          controller.enqueue(new Uint8Array(64));
          if (chunksEmitted >= 20) controller.close();
        },
      });
      const streamFetch = vi.fn(async () => new Response(oversizedStream, { status: 200 }));
      await expect(
        fetchSafeExternalImage("https://cdn.shopify.com/huge.jpg", {
          fetcher: streamFetch as typeof fetch,
          lookupFn: publicLookup,
          maxBytes: 100,
        }),
      ).rejects.toThrow("Image size out of bounds");
      expect(chunksEmitted).toBeLessThan(5);
    });
  });

  describe("P1-10: CI deploy.yml & pos-quality.yml hardening", () => {
    it("separates build from secret-bearing deploy, pins SHAs, drops ssh-keyscan, and restricts permissions", () => {
      const deployYml = readRepoFile(".github/workflows/deploy.yml");
      const qualityYml = readRepoFile(".github/workflows/pos-quality.yml");

      expect(deployYml).not.toContain("ssh-keyscan");
      expect(deployYml).toContain("DEPLOY_KNOWN_HOSTS");
      expect(deployYml).toContain("StrictHostKeyChecking=yes");
      expect(deployYml).toContain("actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02");
      expect(deployYml).toContain("actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093");
      expect(deployYml).toContain("printf -v REMOTE_PATH '%q'");

      // Deploy job must not run pnpm install or pnpm build locally and must not have job-level env
      const deploySection = deployYml.slice(deployYml.indexOf("  deploy:"));
      expect(deploySection).not.toContain("pnpm build");
      expect(deploySection).not.toContain("actions/checkout@");
      expect(deploySection.slice(0, deploySection.indexOf("    steps:"))).not.toContain("\n    env:");

      // Every external action uses a 40-char commit SHA
      for (const yml of [deployYml, qualityYml]) {
        const usesMatches = [...yml.matchAll(/uses:\s+([^\s#]+)/g)].map((m) => m[1]);
        for (const ref of usesMatches) {
          if (ref.startsWith("./")) continue;
          expect(ref, `action ${ref} must be SHA-pinned`).toMatch(/@[0-9a-f]{40}$/);
        }
      }

      expect(qualityYml).toMatch(/^permissions:\s*\n\s+contents:\s*read/m);
    });
  });

  describe("P2-17..20: Order RBAC/limit/batching, source allowlist, atomic wallet cancel, and open redirects", () => {
    it("P2-17: enforces manager orders grant in assertCanAccessOrder and GET /api/orders, clamps limit, and batches order_items", async () => {
      const lookup = {
        findStaffStoreId: async () => "store-a",
        loadManagerGrant: async () => ({ all: false, sections: ["pos" as const] }),
      };

      // Manager without 'orders' grant can access OWN order, but NOT another customer's store order
      await expect(
        assertCanAccessOrder(
          { id: "m-1", email: "m@example.com", role: "manager", staffId: "st-1" },
          { user_id: "m-1", store_id: "store-a" },
          lookup,
        ),
      ).resolves.toBeUndefined();

      await expect(
        assertCanAccessOrder(
          { id: "m-1", email: "m@example.com", role: "manager", staffId: "st-1" },
          { user_id: "other-cust", store_id: "store-a" },
          lookup,
        ),
      ).rejects.toThrow("Unauthorized");

      // GET /api/orders blocks manager without 'orders' grant
      const { GET } = await import("@/app/api/orders/route");
      state.user = { id: "m-1", email: "m@example.com", role: "manager", staffId: "st-1" };
      state.managerGrant = { all: false, sections: ["pos"] };
      const denied = await GET(new Request("http://localhost/api/orders?limit=999"));
      expect(denied.status).toBe(403);

      // Granted manager: clamps limit to [1, 100] and batches order_items via Drizzle inArray (no N+1 $client.execute)
      state.managerGrant = { all: false, sections: ["orders"] };
      state.executeResponder = (sql) => {
        if (sql.includes("SELECT store_id FROM staff")) return [[{ store_id: "store-a" }]];
        if (sql.includes("SELECT * FROM orders")) return [[{ id: "o-1" }, { id: "o-2" }]];
        return [[]];
      };
      state.dbSelectQueue = [[
        { id: "oi-1", order_id: "o-1" },
        { id: "oi-2", order_id: "o-2" },
      ]];
      const ok = await GET(new Request("http://localhost/api/orders?limit=9999"));
      expect(ok.status).toBe(200);
      const ordersQuery = state.executeCalls.find((c) => c.sql.includes("SELECT * FROM orders"));
      expect(ordersQuery?.params.at(-1)).toBe("100");
      expect(state.executeCalls.some((c) => c.sql.includes("order_items"))).toBe(false);
      const body = await ok.json();
      expect(body).toHaveLength(2);
      expect(body[0].items).toHaveLength(1);
      expect(body[1].items).toHaveLength(1);
    });

    it("P2-18: normalizes and restricts POST /api/orders source to web/whatsapp/direct", async () => {
      const { POST } = await import("@/app/api/orders/route");
      const cases: Array<[unknown, string]> = [
        ["POS", "web"],
        ["Pos", "web"],
        ["pos", "web"],
        ["admin", "web"],
        ["WhatsApp", "whatsapp"],
        ["DIRECT", "direct"],
        ["web", "web"],
      ];
      for (const [sent, expected] of cases) {
        state.createOrderSpy.mockClear();
        const res = await POST(new Request("http://localhost/api/orders", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            source: sent,
            items: [{ product_id: "prod-1", quantity: 1 }],
          }),
        }));
        expect(res.status).toBe(200);
        expect(state.createOrderSpy).toHaveBeenCalledWith(expect.objectContaining({ source: expected }));
      }
    });

    it("P2-19: rejects cancelling wallet-paid orders when any active refund exists under FOR UPDATE", async () => {
      const walletOrder = {
        id: "ord-w",
        order_no: "ORD-W",
        store_id: "store-a",
        user_id: "cust-1",
        status: "paid",
        payment_status: "paid",
        financial_status: "paid",
        fulfillment_status: "unfulfilled",
        total_amount: "0.00",
        wallet_amount: "40.00",
        refunded_total: "0.00",
      };

      for (const refundStatus of ["pending", "approved", "processing", "completed"]) {
        state.txSelectQueue = [[walletOrder], [{ id: "rf-active", status: refundStatus }]];
        await expect(cancelAction("ord-w", { id: "op-1", allowedStoreId: "store-a" }))
          .rejects.toMatchObject({ status: 409 });

        state.dbSelectQueue = [[walletOrder]];
        state.txSelectQueue = [[walletOrder], [{ id: "rf-active", status: refundStatus }]];
        await expect(updateAdminOrder("ord-w", { status: "cancelled", _allowed_store_id: "store-a" }))
          .rejects.toMatchObject({ status: 409 });
      }
    });

    it("P2-20: rejects backslash, control chars, and cross-origin redirect targets", async () => {
      for (const bad of ["/\\evil.com", "\\\\evil.com", "/ok\r\nSet-Cookie: a=1", "/ok\x00", "//evil.com"]) {
        expect(() => normalizePath(bad)).toThrow();
        expect(isValidRedirectPath(bad)).toBe(false);
      }
      expect(normalizePath("/old-page/")).toBe("/old-page");
      expect(isValidRedirectPath("/products/tea")).toBe(true);

      const { GET } = await import("@/app/[...legacyPath]/route");
      state.resolveRedirectSpy.mockResolvedValueOnce({ new_path: "//evil.com/phish", status_code: 301 });
      await expect(
        GET(new NextRequest("https://shop.example/old"), { params: Promise.resolve({ legacyPath: ["old"] }) }),
      ).rejects.toBe(state.notFoundError);

      state.resolveRedirectSpy.mockResolvedValueOnce({ new_path: "/\\evil.com", status_code: 301 });
      await expect(
        GET(new NextRequest("https://shop.example/old"), { params: Promise.resolve({ legacyPath: ["old"] }) }),
      ).rejects.toBe(state.notFoundError);

      state.resolveRedirectSpy.mockResolvedValueOnce({ new_path: "/products/new", status_code: 301 });
      const ok = await GET(new NextRequest("https://shop.example/old?ref=1"), {
        params: Promise.resolve({ legacyPath: ["old"] }),
      });
      expect(ok.status).toBe(301);
      expect(ok.headers.get("location")).toBe("https://shop.example/products/new?ref=1");
    });
  });

  describe("P3 Hardening: CSP, remotePatterns, export dates, cron header-only, AI webhook, currency detect rate limit", () => {
    it("tightens CSP and remotePatterns in next.config.mjs and keeps abandoned tradingweb-deploy/next.config.ts deleted", () => {
      const mainConfig = readRepoFile("next.config.mjs");
      expect(mainConfig).toContain("default-src 'self'");
      expect(mainConfig).toContain("script-src 'self'");
      expect(mainConfig).toContain("img-src 'self'");
      expect(mainConfig).toContain("connect-src 'self'");
      expect(mainConfig).toContain("frame-ancestors 'none'");
      expect(mainConfig).toContain("object-src 'none'");
      expect(mainConfig).not.toContain("hostname: '*'");
      expect(mainConfig).not.toContain('hostname: "*"');
      expect(mainConfig).toContain("cdn.shopify.com");

      expect(existsSync(resolve(process.cwd(), "tradingweb-deploy/next.config.ts"))).toBe(false);
    });

    it("rejects non-YYYY-MM-DD date_from/date_to in GET /api/admin/orders/export", async () => {
      state.user = { id: "adm-1", email: "adm@example.com", role: "admin", staffId: "st-adm" };
      const { GET } = await import("@/app/api/admin/orders/export/route");
      const badFrom = await GET(new NextRequest("http://localhost/api/admin/orders/export?date_from=2026-01-01%22;evil"));
      expect(badFrom.status).toBe(400);
      const badTo = await GET(new NextRequest("http://localhost/api/admin/orders/export?date_to=not-a-date"));
      expect(badTo.status).toBe(400);
    });

    it("enforces header-only CRON_SECRET auth (rejects ?key=)", () => {
      vi.stubEnv("CRON_SECRET", "super-secret-cron-token");
      expect(isAuthorizedCronRequest(new Request("https://shop.example/api/cron/email-outbox?key=super-secret-cron-token"))).toBe(false);
      expect(isAuthorizedCronRequest(new Request("https://shop.example/api/cron/email-outbox", {
        headers: { "x-cron-secret": "super-secret-cron-token" },
      }))).toBe(true);
      expect(isAuthorizedCronRequest(new Request("https://shop.example/api/cron/email-outbox", {
        headers: { authorization: "Bearer super-secret-cron-token" },
      }))).toBe(true);
    });

    it("uses timing-safe auth and generic 500 error in POST /api/chat/ai-webhook", async () => {
      vi.stubEnv("AI_API_KEY", "ai-secret-key-999");
      const { POST } = await import("@/app/api/chat/ai-webhook/route");

      const badAuth = await POST(new NextRequest("http://localhost/api/chat/ai-webhook", {
        method: "POST",
        headers: { authorization: "Bearer wrong", "content-type": "application/json" },
        body: JSON.stringify({ conversation_id: "c1", content: "hi" }),
      }));
      expect(badAuth.status).toBe(401);

      state.aiReplySpy.mockRejectedValueOnce(new Error("SQL syntax near secret_table"));
      const errRes = await POST(new NextRequest("http://localhost/api/chat/ai-webhook", {
        method: "POST",
        headers: { authorization: "Bearer ai-secret-key-999", "content-type": "application/json" },
        body: JSON.stringify({ conversation_id: "c1", content: "hi" }),
      }));
      expect(errRes.status).toBe(500);
      expect(await errRes.json()).toEqual({ error: "Internal server error" });
    });

    it("rate-limits GET /api/currency/detect per IP", async () => {
      vi.stubEnv("TRUST_PROXY_HEADERS", "true");
      const { GET } = await import("@/app/api/currency/detect/route");
      let lastStatus = 0;
      for (let i = 0; i < 31; i++) {
        const res = await GET(new NextRequest("http://localhost/api/currency/detect", {
          headers: { "x-real-ip": "198.51.100.77", "cf-ipcountry": "US" },
        }));
        lastStatus = res.status;
      }
      expect(lastStatus).toBe(429);
    });
  });
});
