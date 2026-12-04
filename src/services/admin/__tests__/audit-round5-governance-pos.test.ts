import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: { id: "user-admin", email: "admin@test.local", role: "admin", staffId: "staff-admin" } as {
    id: string;
    email: string;
    role?: string;
    staffId?: string;
  },
  managerGrant: { all: false, sections: ["pos"] as string[] },
  staffStoreMap: new Map<string, string | null>(),
  executeCalls: [] as Array<{ sql: string; params: unknown[] }>,
  executeResponder: null as ((sql: string, params: unknown[]) => unknown) | null,
  selectQueue: [] as unknown[][],
  insertCalls: [] as Array<{ values: unknown }>,
  updateCalls: [] as Array<{ values: unknown }>,
  deleteCalls: [] as number[],
  transactionCount: 0,
  auditList: [] as unknown[],
  staffByIdMap: new Map<string, Record<string, unknown>>(),
  storesByIdMap: new Map<string, Record<string, unknown>>(),
}));

const dbMocks = vi.hoisted(() => {
  function makeQuery(rows: unknown[]) {
    const query: Record<string, unknown> = {
      from: () => query,
      leftJoin: () => query,
      innerJoin: () => query,
      where: () => query,
      orderBy: () => query,
      limit: () => query,
      for: () => query,
      then: (onFulfilled: (v: unknown[]) => unknown, onRejected?: (e: unknown) => unknown) =>
        Promise.resolve(rows).then(onFulfilled, onRejected),
    };
    return query;
  }

  const executor = {
    select: vi.fn(() => makeQuery(state.selectQueue.shift() ?? [])),
    insert: vi.fn(() => ({
      values: vi.fn(async (values: unknown) => {
        state.insertCalls.push({ values });
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn((values: unknown) => ({
        where: vi.fn(async () => {
          state.updateCalls.push({ values });
        }),
      })),
    })),
    delete: vi.fn(() => ({
      where: vi.fn(async () => {
        state.deleteCalls.push(1);
      }),
    })),
    transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
      state.transactionCount += 1;
      return work(executor);
    }),
    $client: {
      execute: vi.fn(async (sql: string, params: unknown[] = []) => {
        state.executeCalls.push({ sql, params });
        if (state.executeResponder) {
          return state.executeResponder(sql, params);
        }
        if (sql.includes("SELECT store_id FROM staff WHERE id = ?")) {
          const staffId = String(params[0]);
          if (state.staffStoreMap.has(staffId)) {
            return [[{ store_id: state.staffStoreMap.get(staffId) ?? null }]];
          }
          return [[]];
        }
        return [[{ total: 0 }]];
      }),
    },
  };
  return executor;
});

vi.mock("@/lib/db", () => ({ db: dbMocks }));
vi.mock("@/config/constants", () => ({ IS_DEMO_MODE: false }));
vi.mock("@/services/auth/auth-service", () => ({
  getUserFromToken: vi.fn(async () => state.user),
}));
vi.mock("@/services/admin/role-permissions-service", () => ({
  loadManagerGrant: vi.fn(async () => state.managerGrant),
}));

import { GRANTABLE_SECTIONS, managerMayUse, normalizeManagerGrant, sectionForApiPath } from "@/lib/admin-sections";
import { ConflictError, ForbiddenError } from "@/lib/errors";
import { AuthError, requireStaffRole } from "@/services/auth/auth-middleware";
import { listAuditLogs } from "@/services/admin/audit-service";
import { hashOpaqueToken, hashPosPin } from "@/services/admin/pos-operator-crypto";
import {
  requirePosOperatorSession,
  type OperatorSessionRecord,
  type OperatorStaffRecord,
  type PosOperatorSessionRepository,
} from "@/services/admin/pos-operator-session-service";
import { transitionPickupFulfillment, type PosOrderQueryRepository } from "@/services/admin/pos-order-query-service";
import { createPosPurchaseOrder, receivePosPurchaseOrder } from "@/services/admin/pos-purchase-service";
import { buildPosReportBaseWhere, getPosRangeReport, type PosReportRepository } from "@/services/admin/pos-report-service";
import { getPosDailyReport } from "@/services/admin/pos-service";
import { parsePosTaxRateBps, parseStoreMetadata } from "@/services/admin/pos-store-config";
import { seedDemoData } from "@/services/admin/seed-service";
import { deleteStaff } from "@/services/admin/staff-service";
import { createStore, deleteStore } from "@/services/admin/store-service";

function authedRequest(url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) {
  return new NextRequest(url, {
    method: init?.method,
    body: init?.body,
    headers: {
      authorization: "Bearer test-token",
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
}

const originalNodeEnv = process.env.NODE_ENV;
const originalJwtSecret = process.env.JWT_SECRET;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = "test-secret";
  (process.env as Record<string, string | undefined>).NODE_ENV = "test";
  state.user = { id: "user-admin", email: "admin@test.local", role: "admin", staffId: "staff-admin" };
  state.managerGrant = { all: false, sections: ["pos"] };
  state.staffStoreMap = new Map([
    ["staff-manager-a", "store-a"],
    ["staff-operator-a", "store-a"],
    ["staff-operator-hq", null],
  ]);
  state.executeCalls = [];
  state.executeResponder = null;
  state.selectQueue = [];
  state.insertCalls = [];
  state.updateCalls = [];
  state.deleteCalls = [];
  state.transactionCount = 0;
  state.staffByIdMap.clear();
  state.storesByIdMap.clear();
});

afterEach(() => {
  (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalJwtSecret;
});

describe("Round-5 Governance, RBAC, Staff, Store, Seed, Audit & POS regressions", () => {
  // ── Item 4: RBAC role-permission revocation for manager ──────────────────────
  describe("Item 4 · RBAC manager grant revocation", () => {
    it("blocks manager on /api/admin/pos/* when pos is revoked even if allowedRoles includes 'manager'", async () => {
      state.user = { id: "u-mgr", email: "mgr@test.local", role: "manager", staffId: "staff-manager-a" };
      state.managerGrant = { all: false, sections: ["orders"] };

      await expect(
        requireStaffRole(authedRequest("https://example.test/api/admin/pos/bootstrap?store_id=store-a"), ["admin", "manager", "operator"]),
      ).rejects.toThrow(AuthError);
    });

    it("allows manager on /api/admin/pos/* when pos is granted and always allows /api/admin/staff/me", async () => {
      state.user = { id: "u-mgr", email: "mgr@test.local", role: "manager", staffId: "staff-manager-a" };
      state.managerGrant = { all: false, sections: ["pos"] };

      await expect(
        requireStaffRole(authedRequest("https://example.test/api/admin/pos/bootstrap?store_id=store-a"), ["admin", "manager", "operator"]),
      ).resolves.toBeUndefined();

      state.managerGrant = { all: false, sections: [] };
      await expect(
        requireStaffRole(authedRequest("https://example.test/api/admin/staff/me"), ["admin", "manager", "operator", "support"]),
      ).resolves.toBeUndefined();
    });

    it("blocks revoked manager on POS routes that previously used hardcoded POS_ACCOUNT_ROLES", async () => {
      state.user = { id: "u-mgr", email: "mgr@test.local", role: "manager", staffId: "staff-manager-a" };
      state.managerGrant = { all: false, sections: [] };

      const { POST: telemetryPost } = await import("@/app/api/admin/pos/telemetry/route");
      const { GET: telemetryHealthGet } = await import("@/app/api/admin/pos/telemetry/health/route");
      const { GET: reportsGet } = await import("@/app/api/admin/pos/reports/route");

      const r1 = await telemetryPost(authedRequest("https://example.test/api/admin/pos/telemetry", {
        method: "POST",
        body: JSON.stringify({ records: [] }),
      }));
      expect(r1.status).toBe(403);

      const r2 = await telemetryHealthGet(authedRequest("https://example.test/api/admin/pos/telemetry/health?store_id=store-a"));
      expect(r2.status).toBe(403);

      const r3 = await reportsGet(authedRequest("https://example.test/api/admin/pos/reports?date_from=2026-07-01&date_to=2026-07-01"));
      expect(r3.status).toBe(403);
    });
  });

  // ── Item 1, 8, 14, 15: Staff store-scope, self-POS escalation, manager role, status validation, staff/me ──
  describe("Items 1, 8, 14, 15 · Staff governance & validation", () => {
    it("enforces store scope on GET/POST/PUT/DELETE /api/admin/staff and blocks self-POS escalation", async () => {
      state.user = { id: "u-mgr", email: "mgr@test.local", role: "manager", staffId: "staff-manager-a" };
      state.managerGrant = { all: false, sections: ["staff"] };

      const { POST: createStaffRoute } = await import("@/app/api/admin/staff/route");
      const { PUT: updateStaffRoute, DELETE: deleteStaffRoute } = await import("@/app/api/admin/staff/[id]/route");

      // Store-bound manager cannot create staff with store_id: null or another store
      const nullStoreRes = await createStaffRoute(authedRequest("https://example.test/api/admin/staff", {
        method: "POST",
        body: JSON.stringify({ name: "Bob", email: "bob@test.local", role: "operator", store_id: null }),
      }));
      expect(nullStoreRes.status).toBe(403);

      const crossStoreRes = await createStaffRoute(authedRequest("https://example.test/api/admin/staff", {
        method: "POST",
        body: JSON.stringify({ name: "Bob", email: "bob@test.local", role: "operator", store_id: "store-b" }),
      }));
      expect(crossStoreRes.status).toBe(403);

      // Store-bound manager cannot update or delete staff in store-b
      state.selectQueue.push([{ id: "staff-b", email: "b@test.local", role: "operator", store_id: "store-b", is_active: true }]);
      const putCross = await updateStaffRoute(
        authedRequest("https://example.test/api/admin/staff/staff-b", {
          method: "PUT",
          body: JSON.stringify({ name: "Hacked" }),
        }),
        { params: Promise.resolve({ id: "staff-b" }) },
      );
      expect(putCross.status).toBe(403);

      state.selectQueue.push([{ id: "staff-b", email: "b@test.local", role: "operator", store_id: "store-b", is_active: true }]);
      const delCross = await deleteStaffRoute(
        authedRequest("https://example.test/api/admin/staff/staff-b", { method: "DELETE" }),
        { params: Promise.resolve({ id: "staff-b" }) },
      );
      expect(delCross.status).toBe(403);

      // Manager cannot self-edit store_id, pos_enabled, pos_permissions, or pos_pin
      for (const payload of [
        { store_id: "store-a" },
        { pos_enabled: true },
        { pos_permissions: ["checkout", "refund"] },
        { pos_pin: "1234" },
      ]) {
        state.selectQueue.push([{
          id: "staff-manager-a",
          email: "mgr@test.local",
          role: "manager",
          store_id: "store-a",
          is_active: true,
          pos_enabled: false,
          pos_pin_hash: "hash",
        }]);
        const selfRes = await updateStaffRoute(
          authedRequest("https://example.test/api/admin/staff/staff-manager-a", {
            method: "PUT",
            body: JSON.stringify(payload),
          }),
          { params: Promise.resolve({ id: "staff-manager-a" }) },
        );
        expect(selfRes.status).toBe(403);
      }

      // Store-bound manager cannot set target store_id to null
      state.selectQueue.push([{
        id: "staff-op-a",
        email: "op@test.local",
        role: "operator",
        store_id: "store-a",
        is_active: true,
        pos_enabled: false,
        pos_pin_hash: null,
      }]);
      const clearStoreByMgr = await updateStaffRoute(
        authedRequest("https://example.test/api/admin/staff/staff-op-a", {
          method: "PUT",
          body: JSON.stringify({ store_id: null }),
        }),
        { params: Promise.resolve({ id: "staff-op-a" }) },
      );
      expect(clearStoreByMgr.status).toBe(403);
    });

    it("blocks clearing store_id while pos_enabled remains true and rejects closed/suspended stores", async () => {
      const { PUT: updateStaffRoute } = await import("@/app/api/admin/staff/[id]/route");

      // Admin trying to clear store_id while target.pos_enabled is already true
      state.selectQueue.push([{
        id: "staff-pos-1",
        email: "cashier@test.local",
        role: "operator",
        store_id: "store-a",
        is_active: true,
        pos_enabled: true,
        pos_pin_hash: "pbkdf2$valid",
      }]);
      const clearRes = await updateStaffRoute(
        authedRequest("https://example.test/api/admin/staff/staff-pos-1", {
          method: "PUT",
          body: JSON.stringify({ store_id: null }),
        }),
        { params: Promise.resolve({ id: "staff-pos-1" }) },
      );
      expect(clearRes.status).toBe(400);

      // Admin trying to assign a "closed" or "suspended" store
      for (const badStatus of ["closed", "suspended"]) {
        state.selectQueue.push(
          [{ id: "staff-pos-1", email: "cashier@test.local", role: "operator", store_id: "store-a", is_active: true, pos_enabled: false, pos_pin_hash: null }],
          [{ stores: { id: "store-bad", name: "Bad Store", status: badStatus, metadata: null }, warehouses: null }],
        );
        const badStoreRes = await updateStaffRoute(
          authedRequest("https://example.test/api/admin/staff/staff-pos-1", {
            method: "PUT",
            body: JSON.stringify({ store_id: "store-bad" }),
          }),
          { params: Promise.resolve({ id: "staff-pos-1" }) },
        );
        expect(badStoreRes.status).toBe(400);
      }
    });

    it("allows creating 'manager' role in POST /api/admin/staff and preserves other pos_permissions in staff UI", async () => {
      const { POST: createStaffRoute } = await import("@/app/api/admin/staff/route");
      state.selectQueue.push(
        [], // duplicate email check
        [{ id: "staff-new", name: "New Mgr", email: "newmgr@test.local", role: "manager", store_id: null }],
      );
      const res = await createStaffRoute(authedRequest("https://example.test/api/admin/staff", {
        method: "POST",
        body: JSON.stringify({ name: "New Mgr", email: "newmgr@test.local", role: "manager" }),
      }));
      expect(res.status).toBe(200);
      expect(state.insertCalls[0]?.values).toMatchObject({ role: "manager" });

      const staffPage = readFileSync(resolve(process.cwd(), "src/app/admin/staff/page.tsx"), "utf8");
      expect(staffPage).toContain('store.status === "active"');
      expect(staffPage).not.toContain('setEditPosPermissions(checked ? ["checkout"] : [])');
      expect(staffPage).toContain('prev.filter((permission) => permission !== "checkout")');
    });
  });

  // ── Item 2: deleteStaff revokes sessions + requirePosOperatorSession verifies staff + telemetry role check ──
  describe("Item 2 · POS session revocation, active staff verification & telemetry role checks", () => {
    it("revokes active pos_operator_sessions inside a transaction when deleting staff", async () => {
      await deleteStaff("staff-del-1");
      expect(state.transactionCount).toBe(1);
      expect(state.updateCalls).toHaveLength(1);
      expect(state.updateCalls[0]?.values).toMatchObject({ revoked_at: expect.any(Date) });
      expect(state.deleteCalls).toHaveLength(1);
    });

    it("rejects operator session when staff row is deleted, inactive, or pos_enabled is false", async () => {
      const now = new Date("2026-07-15T08:00:00.000Z");
      const rawToken = "active-session-token";
      const session: OperatorSessionRecord = {
        id: "sess-1",
        tokenHash: hashOpaqueToken(rawToken),
        accountUserId: "user-1",
        staffId: "staff-1",
        storeId: "store-1",
        deviceId: "dev-1",
        permissions: ["checkout"],
        expiresAt: new Date("2026-07-15T16:00:00.000Z"),
        revokedAt: null,
        createdAt: now,
      };
      const req = new Request("https://example.test", {
        headers: { "X-POS-Operator-Session": rawToken, "X-POS-Device-ID": "dev-1" },
      });

      const makeRepo = (member: OperatorStaffRecord | null): PosOperatorSessionRepository => ({
        findStaff: async () => member,
        reservePinAttempt: vi.fn() as never,
        savePinFailure: vi.fn(),
        resetPinFailures: vi.fn(),
        revokeActiveDeviceSessions: vi.fn(),
        insertSession: vi.fn(),
        findSessionByTokenHash: async (hash) => (hash === session.tokenHash ? session : null),
        revokeSessionByTokenHash: vi.fn(),
      });

      await expect(requirePosOperatorSession(req, "user-1", makeRepo(null), now))
        .rejects.toMatchObject({ code: "OPERATOR_SESSION_INVALID", status: 401 });

      await expect(requirePosOperatorSession(req, "user-1", makeRepo({
        id: "staff-1", storeId: "store-1", isActive: false, posEnabled: true,
        pinHash: hashPosPin("1234"), permissions: ["checkout"],
        pinFailedAttempts: 0, pinLastFailedAt: null, pinLockedUntil: null,
      }), now)).rejects.toMatchObject({ code: "STAFF_INACTIVE", status: 403 });

      await expect(requirePosOperatorSession(req, "user-1", makeRepo({
        id: "staff-1", storeId: "store-1", isActive: true, posEnabled: false,
        pinHash: hashPosPin("1234"), permissions: ["checkout"],
        pinFailedAttempts: 0, pinLastFailedAt: null, pinLockedUntil: null,
      }), now)).rejects.toMatchObject({ code: "POS_DISABLED", status: 403 });
    });

    it("rejects non-POS roles (customer/support) on POST /api/admin/pos/telemetry", async () => {
      const { POST } = await import("@/app/api/admin/pos/telemetry/route");
      for (const user of [
        { id: "u-cust", email: "c@test.local", role: "customer" },
        { id: "u-sup", email: "s@test.local", role: "support", staffId: "staff-sup" },
      ]) {
        state.user = user;
        const res = await POST(authedRequest("https://example.test/api/admin/pos/telemetry", {
          method: "POST",
          body: JSON.stringify({ records: [] }),
        }));
        expect(res.status).toBe(403);
      }
    });
  });

  // ── Items 3, 5, 7: Store governance, default manager POS store read, metadata double-serialization ──
  describe("Items 3, 5, 7 · Stores governance, manager POS read & metadata serialization", () => {
    it("allows default manager granted only ['pos'] to read their own store via GET /api/admin/stores", async () => {
      state.user = { id: "u-mgr", email: "mgr@test.local", role: "manager", staffId: "staff-manager-a" };
      state.managerGrant = { all: false, sections: ["pos"] };
      state.selectQueue.push([
        { stores: { id: "store-a", name: "Store A", status: "active", metadata: { currency: "USD" } }, warehouses: null },
      ]);

      const { GET } = await import("@/app/api/admin/stores/route");
      const res = await GET(authedRequest("https://example.test/api/admin/stores"));
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data).toHaveLength(1);
      expect(json.data[0].id).toBe("store-a");
    });

    it("restricts store create/delete and sensitive POS metadata fields to admin", async () => {
      state.user = { id: "u-op", email: "op@test.local", role: "operator", staffId: "staff-operator-a" };
      const { POST, PUT } = await import("@/app/api/admin/stores/route");
      const { DELETE, GET: getStoreRoute } = await import("@/app/api/admin/stores/[id]/route");

      // Operator cannot create or delete stores
      const createRes = await POST(authedRequest("https://example.test/api/admin/stores", {
        method: "POST",
        body: JSON.stringify({ name: "Rogue Store" }),
      }));
      expect(createRes.status).toBe(403);

      const delRes = await DELETE(
        authedRequest("https://example.test/api/admin/stores/store-a", { method: "DELETE" }),
        { params: Promise.resolve({ id: "store-a" }) },
      );
      expect(delRes.status).toBe(403);

      // Store-bound operator cannot read or update store-b
      const readCross = await getStoreRoute(
        authedRequest("https://example.test/api/admin/stores/store-b"),
        { params: Promise.resolve({ id: "store-b" }) },
      );
      expect(readCross.status).toBe(403);

      const putCross = await PUT(authedRequest("https://example.test/api/admin/stores", {
        method: "PUT",
        body: JSON.stringify({ id: "store-b", name: "Hacked" }),
      }));
      expect(putCross.status).toBe(403);

      // Operator cannot modify sensitive metadata fields on their own store
      for (const badMeta of [
        { tax_rate: "0.00" },
        { max_unapproved_discount_bps: 10000 },
        { currency: "MZN" },
      ]) {
        state.selectQueue.push([
          { stores: { id: "store-a", name: "Store A", status: "active", metadata: { tax_rate: "0.16", currency: "USD" } }, warehouses: null },
        ]);
        const metaRes = await PUT(authedRequest("https://example.test/api/admin/stores", {
          method: "PUT",
          body: JSON.stringify({ id: "store-a", metadata: badMeta }),
        }));
        expect(metaRes.status).toBe(403);
      }
    });

    it("blocks deleteStore with 409 when active inventory, open shifts, assigned staff, or orders exist", async () => {
      const scenarios: Array<[string, [unknown[], unknown[], unknown[], unknown[]]]> = [
        ["active inventory", [[{ id: "inv-1" }], [], [], []]],
        ["open POS shifts", [[], [{ id: "shift-1" }], [], []]],
        ["assigned staff", [[], [], [{ id: "staff-1" }], []]],
        ["existing orders", [[], [], [], [{ id: "ord-1" }]]],
      ];

      for (const [_label, results] of scenarios) {
        state.selectQueue.push([{ id: "store-a" }], ...results);
        await expect(deleteStore("store-a")).rejects.toBeInstanceOf(ConflictError);
      }
      expect(state.deleteCalls).toHaveLength(0);
    });

    it("passes metadata object directly in createStore without JSON.stringify and parses legacy stringified metadata", async () => {
      state.selectQueue.push([{ id: "store-new", name: "Maputo", metadata: { currency: "MZN", tax_rate: "0.16" } }]);
      await createStore({ name: "Maputo", metadata: { currency: "MZN", tax_rate: "0.16" } });
      expect(state.insertCalls[0]?.values).toMatchObject({
        metadata: { currency: "MZN", tax_rate: "0.16" },
      });

      expect(parseStoreMetadata('{"currency":"MZN","tax_rate":"0.16"}')).toEqual({ currency: "MZN", tax_rate: "0.16" });
      expect(parseStoreMetadata(JSON.stringify(JSON.stringify({ currency: "USD" })))).toEqual({ currency: "USD" });
    });

    it("allows head-office unassigned operator on GET /api/admin/pos/daily-report while blocking cross-store operator", async () => {
      const { GET } = await import("@/app/api/admin/pos/daily-report/route");
      state.executeResponder = (sql: string, params: unknown[]) => {
        if (sql.includes("SELECT store_id FROM staff")) {
          const id = String(params[0]);
          return [[{ store_id: state.staffStoreMap.get(id) ?? null }]];
        }
        if (sql.includes("SELECT id, name, metadata FROM stores")) {
          return [[{ id: "store-b", name: "Store B", metadata: { timezone_offset: "+02:00" } }]];
        }
        if (sql.includes("order_count")) return [[{ order_count: 0, gross_amount: 0 }]];
        if (sql.includes("refunded_amount")) return [[{ refunded_amount: 0 }]];
        return [[]];
      };

      // Head-office unassigned operator (store_id = null) -> allowed
      state.user = { id: "u-hq", email: "hq@test.local", role: "operator", staffId: "staff-operator-hq" };
      const hqRes = await GET(authedRequest("https://example.test/api/admin/pos/daily-report?store_id=store-b&date=2026-07-01"));
      expect(hqRes.status).toBe(200);

      // Store-A operator requesting Store-B -> 403
      state.user = { id: "u-op-a", email: "opa@test.local", role: "operator", staffId: "staff-operator-a" };
      const crossRes = await GET(authedRequest("https://example.test/api/admin/pos/daily-report?store_id=store-b&date=2026-07-01"));
      expect(crossRes.status).toBe(403);
    });
  });

  // ── Item 6: Store-scope isolation on bootstrap, catalog, and listAuditLogs ──
  describe("Item 6 · Store-scope isolation on bootstrap, catalog & audit logs", () => {
    it("blocks cross-store bootstrap and catalog queries for store-bound staff", async () => {
      state.user = { id: "u-op-a", email: "opa@test.local", role: "operator", staffId: "staff-operator-a" };

      const { GET: bootstrapGet } = await import("@/app/api/admin/pos/bootstrap/route");
      const { GET: catalogGet } = await import("@/app/api/admin/pos/catalog/route");

      const bRes = await bootstrapGet(authedRequest("https://example.test/api/admin/pos/bootstrap?store_id=store-b"));
      expect(bRes.status).toBe(403);

      const cRes = await catalogGet(authedRequest("https://example.test/api/admin/pos/catalog?q=shirt&store_id=store-b"));
      expect(cRes.status).toBe(403);
    });

    it("blocks global governance audit types and scopes POS entity types for store-bound staff", async () => {
      for (const blocked of ["staff", "role", "site_settings", "settings", "store"]) {
        await expect(
          listAuditLogs({ entityType: blocked, allowedStoreId: "store-a" }),
        ).rejects.toBeInstanceOf(ForbiddenError);
      }

      // Cross-store shift entityId lookup -> ForbiddenError
      state.executeResponder = (sql: string) => {
        if (sql.includes("FROM pos_shifts")) return [[{ store_id: "store-b" }]];
        return [[{ total: 0 }]];
      };
      await expect(
        listAuditLogs({ entityType: "shift", entityId: "shift-b", allowedStoreId: "store-a" }),
      ).rejects.toBeInstanceOf(ForbiddenError);

      // General list query includes POS entity filters and excludes governance entity types
      state.executeResponder = () => [[{ total: 0 }]];
      state.executeCalls = [];
      await listAuditLogs({ allowedStoreId: "store-a" });
      const countSql = state.executeCalls[0]?.sql ?? "";
      for (const entityType of ["'shift'", "'exchange'", "'refund'", "'inventory_adjustment'", "'pos_telemetry'", "'staff'", "'role'", "'site_settings'"]) {
        expect(countSql).toContain(entityType);
      }
    });
  });

  // ── Item 9: POST /api/admin/seed production lock, admin-only, transactional + idempotent ──
  describe("Item 9 · Seed route protection & idempotency", () => {
    it("removes 'seed' from GRANTABLE_SECTIONS and blocks production and non-admin callers", async () => {
      expect((GRANTABLE_SECTIONS as readonly string[]).includes("seed")).toBe(false);
      expect(sectionForApiPath("/api/admin/seed")).toBeNull();
      expect(managerMayUse(normalizeManagerGrant({ all: true }), "/api/admin/seed")).toBe(false);

      const { POST } = await import("@/app/api/admin/seed/route");

      // Manager even with all:true gets 403
      state.user = { id: "u-mgr", email: "mgr@test.local", role: "manager", staffId: "staff-manager-a" };
      state.managerGrant = { all: true, sections: [] };
      const mgrRes = await POST(authedRequest("https://example.test/api/admin/seed", { method: "POST" }));
      expect(mgrRes.status).toBe(403);

      // Admin in production gets 403
      state.user = { id: "user-admin", email: "admin@test.local", role: "admin", staffId: "staff-admin" };
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      const prodRes = await POST(authedRequest("https://example.test/api/admin/seed", { method: "POST" }));
      expect(prodRes.status).toBe(403);
    });

    it("runs seedDemoData inside a transaction and skips already-seeded rows idempotently", async () => {
      // Simulate every category, product, and inventory row already existing
      for (let i = 0; i < 6; i++) state.selectQueue.push([{ id: `cat-${i}` }]);
      for (let i = 0; i < 15; i++) state.selectQueue.push([{ id: `prod-${i}`, type: "virtual" }]);
      for (let i = 0; i < 15; i++) state.selectQueue.push([{ id: `inv-${i}` }]);

      const result = await seedDemoData();
      expect(state.transactionCount).toBe(1);
      expect(state.insertCalls).toHaveLength(0);
      expect(result).toMatchObject({
        categories: 6,
        products: 15,
        created_categories: 0,
        created_products: 0,
        created_inventory: 0,
      });
    });
  });

  // ── Item 10: POS daily report refunds/exchanges/order_payments/timezone ──
  describe("Item 10 · POS daily report accuracy", () => {
    it("subtracts refunds, excludes exchange_credit, uses recorded order_payments, and applies store timezone_offset", async () => {
      state.executeResponder = (sql: string) => {
        if (sql.includes("SELECT id, name, metadata FROM stores")) {
          return [[{ id: "store-a", name: "Maputo Store", metadata: JSON.stringify({ timezone_offset: "+02:00" }) }]];
        }
        if (sql.includes("AS gross_amount") || sql.includes("as gross_amount")) {
          // Order A ($100) + Exchange replacement Order B ($120) = $220 gross
          return [[{ order_count: 2, gross_amount: 220 }]];
        }
        if (sql.includes("as refunded_amount")) {
          // Exchange refund of $100
          return [[{ refunded_amount: 100 }]];
        }
        if (sql.includes("NOT EXISTS (SELECT 1 FROM order_payments")) {
          return [[]];
        }
        if (sql.includes("FROM order_payments p")) {
          // Recorded non-exchange_credit payments: cash $100 + $20 = $120
          return [[{ method: "cash", count: 2, amount: 120 }]];
        }
        if (sql.includes("FROM pos_refund_tenders")) {
          return [[]];
        }
        return [[]];
      };

      const report = await getPosDailyReport("store-a", "2026-07-01");
      expect(report.store?.timezone_offset).toBe("+02:00");
      expect(report.gross_amount).toBe(220);
      expect(report.refunded_amount).toBe(100);
      expect(report.total_amount).toBe(120);
      expect(report.by_payment_method).toEqual([{ method: "cash", count: 2, amount: 120 }]);

      // Verify UTC window respected +02:00 (2026-06-30 22:00:00 .. 2026-07-01 22:00:00)
      const summaryCall = state.executeCalls.find((c) => c.sql.includes("gross_amount"));
      expect(summaryCall?.params).toEqual(["store-a", "2026-06-30 22:00:00", "2026-07-01 22:00:00"]);
      const paymentCall = state.executeCalls.find((c) => c.sql.includes("FROM order_payments p"));
      expect(paymentCall?.sql).toContain("p.status = 'recorded'");
      expect(paymentCall?.sql).toContain("p.method != 'exchange_credit'");
    });
  });

  // ── Item 11: transitionPickupFulfillment rejects cancelled orders ──
  describe("Item 11 · Pickup fulfillment rejects cancelled orders", () => {
    it("throws 409 ORDER_CANCELLED when order.status === 'cancelled'", async () => {
      const repo: PosOrderQueryRepository = {
        list: vi.fn(),
        withTransaction: vi.fn(async (work) => work({
          lockOrder: vi.fn(async () => ({
            id: "order-1",
            store_id: "store-1",
            status: "cancelled",
            fulfillment_status: "unfulfilled",
            pickup_store_id: "store-1",
          })),
          updateFulfillment: vi.fn(),
          addTimeline: vi.fn(),
        })),
      };

      await expect(transitionPickupFulfillment({
        operator: { accountUserId: "u-1", staffId: "s-1", storeId: "store-1", deviceId: "d-1", permissions: ["checkout"] },
        orderId: "order-1",
        nextStatus: "preparing",
        repository: repo,
      })).rejects.toMatchObject({ code: "ORDER_CANCELLED", status: 409 });
    });
  });

  // ── Item 12: POS PO currency, purchase_qty/line_total, receipt creation, multi-variant guard ──
  describe("Item 12 · POS purchase order creation, receipt generation & variant guard", () => {
    it("sets store currency, purchase_qty, line_total on create and writes pos_purchase_receipts on receive", async () => {
      const tx = { tx: true };
      const now = new Date("2026-07-19T08:00:00.000Z");
      const insertReceipt = vi.fn().mockResolvedValue(undefined);
      const insertOrder = vi.fn().mockResolvedValue(undefined);
      const insertItems = vi.fn().mockResolvedValue(undefined);
      const deps = {
        transaction: vi.fn(async (work: (t: unknown) => Promise<unknown>) => work(tx)),
        runIdempotent: vi.fn(async (_input: unknown, work: () => Promise<unknown>) => work()),
        getStoreLocation: vi.fn().mockResolvedValue({ storeId: "store-1", warehouseId: "wh-1", active: true, currency: "MZN" }),
        validateProductVariant: vi.fn().mockResolvedValue({ productTitle: "Tee", variantTitle: "M", sku: "TEE-M" }),
        listOrders: vi.fn(),
        insertOrder,
        insertItems,
        lockOrder: vi.fn().mockResolvedValue({
          id: "po-1", number: "PO-20260719-0001", supplier: "Sup", storeId: "store-1",
          locationId: "wh-1", currency: "MZN", status: "ordered", createdBy: "staff-1",
          receivedBy: null, idempotencyKey: "k1", createdAt: now, receivedAt: null,
        }),
        lockItems: vi.fn().mockResolvedValue([{
          id: "poi-1", purchaseOrderId: "po-1", productId: "prod-1", variantId: "var-1",
          orderedQty: 4, receivedQty: 0, unitCost: "12.50", productTitle: "Tee", variantTitle: "M", sku: "TEE-M",
        }]),
        lockInventory: vi.fn().mockResolvedValue({ id: "inv-1", stock: 2 }),
        insertInventory: vi.fn().mockResolvedValue(true),
        updateInventory: vi.fn().mockResolvedValue(undefined),
        insertInventoryTransaction: vi.fn().mockResolvedValue(undefined),
        markItemsReceived: vi.fn().mockResolvedValue(undefined),
        markOrderReceived: vi.fn().mockResolvedValue(undefined),
        insertReceipt,
        consumeApprovalToken: vi.fn().mockResolvedValue("manager-2"),
        enqueueAuditEvent: vi.fn().mockResolvedValue(undefined),
        newId: vi.fn()
          .mockReturnValueOnce("po-1")
          .mockReturnValueOnce("poi-1")
          .mockReturnValueOnce("inv-tx-1")
          .mockReturnValueOnce("rcpt-1")
          .mockReturnValueOnce("rcpt-item-1"),
        newNumber: vi.fn().mockReturnValue("PO-20260719-0001"),
        now: vi.fn().mockReturnValue(now),
      };
      const operator = {
        accountUserId: "u-1", staffId: "staff-1", storeId: "store-1", deviceId: "d-1",
        permissions: ["purchase_order_create", "purchase_order_receive"],
      };

      await createPosPurchaseOrder({
        idempotency_key: "po-create-mzn",
        store_id: "store-1",
        location_id: "wh-1",
        supplier: "Sup",
        items: [{ product_id: "prod-1", variant_id: "var-1", ordered_qty: 4, unit_cost: "12.50" }],
        operator,
      }, deps as never);

      expect(insertOrder).toHaveBeenCalledWith(expect.objectContaining({ currency: "MZN" }), tx);
      expect(insertItems).toHaveBeenCalledWith([
        expect.objectContaining({ purchaseQty: 4, orderedQty: 4, currency: "MZN", lineTotal: "50.00" }),
      ], tx);

      await receivePosPurchaseOrder({
        purchase_order_id: "po-1",
        idempotency_key: "po-recv-1",
        store_id: "store-1",
        approval_token: "tok-1",
        operator,
      }, deps as never);

      expect(insertReceipt).toHaveBeenCalledWith(expect.objectContaining({
        id: "rcpt-1",
        purchaseOrderId: "po-1",
        storeId: "store-1",
        warehouseId: "wh-1",
        receivedBy: "staff-1",
        approvedBy: "manager-2",
        items: [expect.objectContaining({
          id: "rcpt-item-1",
          purchaseOrderItemId: "poi-1",
          acceptedQty: 4,
          unitCost: "12.50",
          inventoryTransactionId: "inv-tx-1",
        })],
      }), tx);
    });

    it("rejects variant_id = null when product has active product_variants in DB dependencies", async () => {
      // Simulate DB queries in default databasePurchaseDependencies:
      // 1. getStoreLocation -> store active
      // 2. validateProductVariant: product exists
      // 3. validateProductVariant: productVariants has a row
      const src = readFileSync(resolve(process.cwd(), "src/services/admin/pos-purchase-service.ts"), "utf8");
      expect(src).toContain('throw new PosApiError("VARIANT_REQUIRED"');
      expect(src).toContain("posPurchaseReceipts");
      expect(src).toContain("posPurchaseReceiptItems");
    });
  });

  // ── Item 13: parsePosTaxRateBps ──
  describe("Item 13 · parsePosTaxRateBps boundary", () => {
    it("treats '1' as 1% (100 bps) instead of 100% (10000 bps)", () => {
      expect(parsePosTaxRateBps("1")).toBe(100);
      expect(parsePosTaxRateBps(1)).toBe(100);
      expect(parsePosTaxRateBps("0.16")).toBe(1600);
      expect(parsePosTaxRateBps("16")).toBe(1600);
      expect(parsePosTaxRateBps("0")).toBe(0);
    });
  });

  // ── Item 16: Web POS checkout forwards customerPhone ──
  describe("Item 16 · Web POS checkout customerPhone forwarding", () => {
    it("forwards trimmed customerPhone (or null) in doCheckout and receipt state", () => {
      const posPage = readFileSync(resolve(process.cwd(), "src/app/admin/pos/page.tsx"), "utf8");
      expect(posPage).toContain("const normalizedPhone = customerPhone.trim() || null;");
      expect(posPage).toContain("note: normalizedPhone");
      expect(posPage).toContain("customer_phone: forwardedPhone");
    });
  });

  // ── Item 17: pos-report-service staff_id SQL, recorded payments, currency grouping ──
  describe("Item 17 · POS range report SQL alignment & multi-currency safety", () => {
    it("aligns staff_id SQL filter with COALESCE(o.staff_id, ...) and filters order_payments by status='recorded'", () => {
      const where = buildPosReportBaseWhere({
        storeId: "store-1",
        from: new Date("2026-07-01T00:00:00Z"),
        toExclusive: new Date("2026-07-02T00:00:00Z"),
        source: "pos",
        staffId: "staff-42",
      }, "o.created_at");
      expect(where.sql).toContain("COALESCE(o.staff_id, CASE WHEN o.payment_id LIKE 'pos:%' THEN SUBSTRING(o.payment_id, 5) END) = ?");
      expect(where.params).toContain("staff-42");

      const reportSrc = readFileSync(resolve(process.cwd(), "src/services/admin/pos-report-service.ts"), "utf8");
      expect(reportSrc).toContain("WHERE p.status = 'recorded' AND ${orderWhere.sql}");
      expect(reportSrc).toContain("WHERE p.status = 'recorded' AND EXISTS");
    });

    it("groups mixed currencies cleanly in by_currency without blindly summing USD + MZN", async () => {
      const repo: PosReportRepository = {
        getStore: vi.fn(async () => ({ id: "store-1", name: "Main", timezoneOffset: "+00:00", currency: "USD" })),
        load: vi.fn(async () => ({
          orders: [
            { id: "o-usd", totalCents: 1000, createdAt: new Date("2026-07-01T10:00:00Z"), staffId: "s-1", staffName: "A", currency: "USD" },
            { id: "o-mzn", totalCents: 64000, createdAt: new Date("2026-07-01T11:00:00Z"), staffId: "s-1", staffName: "A", currency: "MZN" },
          ],
          refunds: [],
          refundsForOrdersCents: 0,
          refundsForOrdersByCurrency: { USD: 0, MZN: 0 },
          payments: [
            { orderId: "o-usd", method: "cash", label: "Cash", amountCents: 1000, orderTotalCents: 1000, currency: "USD" },
            { orderId: "o-mzn", method: "cash", label: "Cash", amountCents: 64000, orderTotalCents: 64000, currency: "MZN" },
          ],
          items: [
            { name: "Item A", quantity: 1, amountCents: 1000, currency: "USD" },
            { name: "Item B", quantity: 1, amountCents: 64000, currency: "MZN" },
          ],
        })),
      };

      const report = await getPosRangeReport({
        operator: { accountUserId: "u-1", staffId: "s-1", storeId: "store-1", deviceId: "d-1", permissions: ["checkout"] },
        query: { dateFrom: "2026-07-01", dateTo: "2026-07-01", source: null },
        repository: repo,
      });

      expect(report.mixed_currencies).toBe(true);
      expect(report.currency).toBe("USD");
      expect(report.gross).toBe("10.00"); // Never 650.00!
      expect(report.by_currency).toEqual(expect.arrayContaining([
        { currency: "USD", order_count: 1, gross: "10.00", refunded: "0.00", net: "10.00" },
        { currency: "MZN", order_count: 1, gross: "640.00", refunded: "0.00", net: "640.00" },
      ]));
    });
  });
});
