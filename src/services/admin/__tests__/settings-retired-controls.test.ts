import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, PUT } from "@/app/api/admin/settings/route";

const { execute, audit } = vi.hoisted(() => ({
  execute: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/services/auth/auth-middleware", () => ({
  requireStaffRole: vi.fn(),
  requireUser: vi.fn(async () => ({ id: "admin-test" })),
  errorResponse: (error: unknown) => { throw error; },
}));
vi.mock("@/services/admin/audit-service", () => ({ logActionSafely: audit }));
vi.mock("@/lib/db", () => ({ db: { $client: { execute } } }));

const url = "http://localhost/api/admin/settings";
function update(body: unknown) {
  return PUT(new NextRequest(url, { method: "PUT", body: JSON.stringify(body) }));
}

beforeEach(() => {
  execute.mockReset();
  audit.mockReset();
});

it("reads site settings and payment status without loading retired security values", async () => {
  execute.mockResolvedValue([[{ key: "site.siteName", value: "Example shop" }]]);

  const response = await GET(new NextRequest(url));
  const { data } = await response.json();

  expect(data.site).toEqual({ siteName: "Example shop" });
  expect(data.payment.source).toBe("env");
  expect(data).not.toHaveProperty("security");
  expect(execute.mock.calls[0][0]).not.toContain("security.%");
});

it("saves and audits site settings from older combined requests without saving security values", async () => {
  const response = await update({ site: { siteName: "Example shop" }, security: { forceHttps: false } });

  expect(response.status).toBe(200);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0][1]).toEqual(["site.siteName", "Example shop"]);
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({ details: { keys: ["site.siteName"] } }));
});

it("rejects retired security-only updates before any database write", async () => {
  const response = await update({ security: { twoFactorEnabled: true } });

  expect(response.status).toBe(400);
  expect(execute).not.toHaveBeenCalled();
  expect(audit).not.toHaveBeenCalled();
});
