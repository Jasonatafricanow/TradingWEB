import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), record: vi.fn(), recover: vi.fn() }));
vi.mock("@/services/notifications/abandoned-cart-service", () => ({
  recordAbandonedCart: mocks.record, markRecovered: mocks.recover,
}));
vi.mock("@/services/auth/auth-middleware", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/auth/auth-middleware")>(),
  requireUser: mocks.requireUser,
}));

import { POST, PUT } from "@/app/api/abandoned-carts/route";
import { AuthError } from "@/services/auth/auth-middleware";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireUser.mockResolvedValue({ id: "signed-in-customer" });
  mocks.record.mockResolvedValue({ success: true, id: "cart" });
  mocks.recover.mockResolvedValue(undefined);
});

describe("abandoned cart HTTP identity", () => {
  it("uses the authenticated identity and ignores supplied customer email and user ID", async () => {
    const items = [{ id: "product", quantity: 1 }];
    const response = await POST(new NextRequest("http://localhost/api/abandoned-carts", {
      method: "POST", body: JSON.stringify({ user_id: "victim", email: "victim@example.com", items, total: 10 }),
    }));
    expect(response.status).toBe(200);
    expect(mocks.record).toHaveBeenCalledWith({ user_id: "signed-in-customer", items, total: 10 });
  });

  it("rejects unsigned requests before recording", async () => {
    mocks.requireUser.mockRejectedValue(new AuthError("Not authenticated"));
    const response = await POST(new NextRequest("http://localhost/api/abandoned-carts", { method: "POST" }));
    expect(response.status).toBe(401);
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed JSON", async () => {
    const response = await POST(new NextRequest("http://localhost/api/abandoned-carts", { method: "POST", body: "{" }));
    expect(response.status).toBe(400);
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("uses only the signed-in customer when requesting recovery", async () => {
    const response = await PUT(new NextRequest("http://localhost/api/abandoned-carts", {
      method: "PUT", body: JSON.stringify({ user_id: "victim" }),
    }));
    expect(response.status).toBe(200);
    expect(mocks.recover).toHaveBeenCalledWith("signed-in-customer");
  });
});
