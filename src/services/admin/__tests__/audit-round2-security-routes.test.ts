import { beforeEach, describe, expect, it, vi } from "vitest";

const state = {
  user: { id: "user-1", email: "user@example.com", role: "customer" } as {
    id: string;
    email: string;
    role?: string;
    staffId?: string;
  },
  order: {
    id: "ord-1",
    user_id: "user-owner",
    store_id: "store-b",
    status: "paid",
    payment_status: "paid",
  } as Record<string, unknown> | null,
  staffStoreId: "store-a" as string | null | undefined,
  managerGrant: { all: false, sections: ["orders"] as string[] },
};

vi.mock("@/services/auth/auth-middleware", async () => {
  const actual = await vi.importActual<typeof import("@/services/auth/auth-middleware")>(
    "@/services/auth/auth-middleware",
  );
  return {
    ...actual,
    requireUser: vi.fn(async () => state.user),
    requireStaffRole: vi.fn(async () => {
      if (!state.user.staffId) throw new actual.AuthError("Insufficient permissions", 403);
    }),
  };
});

vi.mock("@/lib/db", () => {
  // GET /api/products/[id] reads product_images through drizzle when not in demo mode
  // (CI sets DB_HOST), so provide a chain that resolves to no images.
  const imageQuery = {
    from: () => imageQuery,
    where: () => imageQuery,
    orderBy: async () => [],
  };
  return {
    db: {
      $client: {
        execute: vi.fn(async () => [[{ store_id: state.staffStoreId }]]),
      },
      select: vi.fn(() => imageQuery),
    },
  };
});

vi.mock("@/services/orders/order-service", () => ({
  getOrder: vi.fn(async () => state.order),
  cancelUnpaidOrder: vi.fn(async () => true),
}));

vi.mock("@/services/admin/role-permissions-service", () => ({
  loadManagerGrant: vi.fn(async () => state.managerGrant),
}));

vi.mock("@/services/invoice-service", () => ({
  generateInvoiceHtml: vi.fn(async () => "<html><body>Invoice</body></html>"),
}));

vi.mock("@/services/admin/orders-service", () => ({
  getAdminOrderDetail: vi.fn(async (_id: string, allowedStoreId?: string | null) => {
    if (!state.order) return null;
    if (allowedStoreId && String(state.order.store_id || "") !== allowedStoreId) {
      const { AuthError } = await import("@/services/auth/auth-middleware");
      throw new AuthError("Access denied for this store order", 403);
    }
    return state.order;
  }),
  updateAdminOrder: vi.fn(async (_id: string, data: Record<string, unknown>) => {
    if (!state.order) return null;
    const allowedStoreId = data._allowed_store_id as string | null | undefined;
    if (allowedStoreId && String(state.order.store_id || "") !== allowedStoreId) {
      const { AuthError } = await import("@/services/auth/auth-middleware");
      throw new AuthError("Access denied for this store order", 403);
    }
    return state.order;
  }),
}));

vi.mock("@/services/products/product-service", () => ({
  resolveStorefrontProduct: vi.fn(async () => ({
    kind: "ok",
    canonicalPath: "/products/test",
    product: {
      id: "prod-1",
      title: "Public Product",
      price: "250.00",
      cost_price: "99.00",
      seller_id: "internal-seller",
    },
  })),
  getProductById: vi.fn(async () => ({
    id: "prod-1",
    title: "Public Product",
    price: "250.00",
  })),
}));

vi.mock("@/services/products/variant-service", () => ({
  getVariants: vi.fn(async () => ({
    data: [
      { id: "var-1", sku: "SKU-1", price: "250.00", cost: "99.00", stock: 10 },
    ],
    error: null,
  })),
}));

describe("Audit Round 2 — Route handler security enforcement", () => {
  beforeEach(() => {
    state.user = { id: "user-1", email: "user@example.com", role: "customer" };
    state.order = { id: "ord-1", user_id: "user-owner", store_id: "store-b" };
    state.staffStoreId = "store-a";
    state.managerGrant = { all: false, sections: ["orders"] };
  });

  it("strips cost_price and seller_id on GET /api/products/[id]", async () => {
    const { GET } = await import("@/app/api/products/[id]/route");
    const res = await GET(new Request("http://localhost/api/products/prod-1"), {
      params: Promise.resolve({ id: "prod-1" }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.price).toBe("250.00");
    expect(Object.prototype.hasOwnProperty.call(json.data, "cost_price")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(json.data, "seller_id")).toBe(false);
  });

  it("strips variant cost on GET /api/products/[id]/variants", async () => {
    const { GET } = await import("@/app/api/products/[id]/variants/route");
    const res = await GET(new Request("http://localhost/api/products/prod-1/variants"), {
      params: Promise.resolve({ id: "prod-1" }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data[0].sku).toBe("SKU-1");
    expect(Object.prototype.hasOwnProperty.call(json.data[0], "cost")).toBe(false);
  });

  it("blocks another customer (even with role='customer') and cross-store staff on GET /api/orders/[id] & invoice", async () => {
    const { GET: orderGet } = await import("@/app/api/orders/[id]/route");
    const { GET: invGet } = await import("@/app/api/orders/[id]/invoice/route");

    const r1 = await orderGet(new Request("http://localhost/api/orders/ord-1") as never, {
      params: Promise.resolve({ id: "ord-1" }),
    });
    expect(r1.status).toBe(403);

    const r1Inv = await invGet(new Request("http://localhost/api/orders/ord-1/invoice") as never, {
      params: Promise.resolve({ id: "ord-1" }),
    });
    expect(r1Inv.status).toBe(403);

    // Store-A manager blocked from Store-B order
    state.user = { id: "mgr-a", email: "m@example.com", role: "manager", staffId: "st-a" };
    state.staffStoreId = "store-a";
    const r2 = await orderGet(new Request("http://localhost/api/orders/ord-1") as never, {
      params: Promise.resolve({ id: "ord-1" }),
    });
    expect(r2.status).toBe(403);

    // Store-A manager allowed on Store-A order
    state.order = { id: "ord-1", user_id: "user-owner", store_id: "store-a" };
    const r3 = await orderGet(new Request("http://localhost/api/orders/ord-1") as never, {
      params: Promise.resolve({ id: "ord-1" }),
    });
    expect(r3.status).toBe(200);

    const r3Inv = await invGet(new Request("http://localhost/api/orders/ord-1/invoice") as never, {
      params: Promise.resolve({ id: "ord-1" }),
    });
    expect(r3Inv.status).toBe(200);
  });

  it("enforces store scope on GET & PATCH /api/admin/orders/[id]", async () => {
    const { GET, PATCH } = await import("@/app/api/admin/orders/[id]/route");
    state.user = { id: "mgr-a", email: "m@example.com", role: "manager", staffId: "st-a" };
    state.staffStoreId = "store-a";
    state.order = { id: "ord-1", user_id: "user-owner", store_id: "store-b" };

    const getForbidden = await GET(new Request("http://localhost/api/admin/orders/ord-1"), {
      params: Promise.resolve({ id: "ord-1" }),
    });
    expect(getForbidden.status).toBe(403);

    const patchForbidden = await PATCH(
      new Request("http://localhost/api/admin/orders/ord-1", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "processing" }),
      }),
      { params: Promise.resolve({ id: "ord-1" }) },
    );
    expect(patchForbidden.status).toBe(403);

    state.user = { id: "adm-1", email: "adm@example.com", role: "admin", staffId: "st-adm" };
    const getAdmin = await GET(new Request("http://localhost/api/admin/orders/ord-1"), {
      params: Promise.resolve({ id: "ord-1" }),
    });
    expect(getAdmin.status).toBe(200);
  });
});
