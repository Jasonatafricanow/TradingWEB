import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  aggregateCurrencyAmounts,
  buildUsdConversionSql,
  convertToUsd,
  netOrderRevenueExpr,
  paidOrderCondition,
} from "@/services/orders/paid-criteria";
import { validateCouponFields } from "@/services/admin/coupon-service";
import { clampTrafficDays } from "@/services/admin/traffic-service";

const r = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("Audit Round 5 — Growth, Customer, Coupon, Membership, Affiliate, Analytics & Briefing", () => {
  describe("P0-1 & P0-2: Customer password_hash stripping & /admin/customers/[id] contract", () => {
    it("uses explicit column projection (never SELECT u.* or full users select) and strips password_hash", () => {
      const svc = r("src/services/admin/customer-service.ts");
      const route = r("src/app/api/admin/customers/route.ts");
      expect(svc).not.toContain("SELECT u.*");
      expect(svc).toContain("delete user.password_hash");
      expect(route).not.toMatch(/db\s*\.\s*select\(\s*\)\s*\.\s*from\(\s*users\s*\)/);
      expect(route).toContain("email: users.email");
    });

    it("returns info, orders with order_items, membership, addresses and links orders to /admin/orders/[id]", () => {
      const svc = r("src/services/admin/customer-service.ts");
      const page = r("src/app/admin/customers/[id]/page.tsx");
      expect(svc).toContain("order_items: itemsByOrder.get(o.id) ?? []");
      expect(svc).toContain("addresses");
      expect(svc).toContain("membership");
      expect(svc).toContain("info,");
      expect(page).toContain("/admin/orders/${order.id}");
      expect(page).not.toContain('href={`/orders/${order.id}`}');
    });
  });

  describe("P0-3 & P1-9: Affiliate exit race condition, suspended self-payout block, payout & lifecycle", () => {
    it("blocks non-active affiliates in /api/affiliates/exit and uses FOR UPDATE transaction + Date timestamps", () => {
      const exitRoute = r("src/app/api/affiliates/exit/route.ts");
      const commSvc = r("src/services/affiliate/commission-service.ts");
      const affSvc = r("src/services/affiliate/affiliate-service.ts");

      expect(exitRoute).toContain('affiliate.status !== "active"');
      expect(commSvc).toContain("beginTransaction()");
      expect(commSvc).toContain("FOR UPDATE");
      expect(commSvc).toContain("WHERE id = ? AND status = ?");
      expect(commSvc).not.toContain(".toISOString()");
      expect(affSvc).not.toContain(".toISOString()");
      expect(affSvc).toContain("min_payout");
      expect(affSvc).toContain("total_paid = ?");
      expect(affSvc).toContain("existing.status === 'deactivated'");
      expect(affSvc).toContain("input.rate ?? 5");
      expect(affSvc).toContain("ER_DUP_ENTRY");
    });

    it("enforces min_payout, rejects fractional-cent <= 0 payouts, and blocks reactivating deactivated affiliates at runtime", async () => {
      vi.resetModules();
      const queries: Array<{ sql: string; params?: unknown[] }> = [];
      const mockConn = {
        beginTransaction: vi.fn(async () => {}),
        commit: vi.fn(async () => {}),
        rollback: vi.fn(async () => {}),
        release: vi.fn(() => {}),
        execute: vi.fn(async (sql: string, params?: unknown[]) => {
          queries.push({ sql, params });
          if (sql.includes("FROM affiliates WHERE id = ? FOR UPDATE")) {
            return [[{ id: "aff-1", balance: "100.00", min_payout: "25.00", status: "active", total_paid: "10.00" }]];
          }
          if (sql.includes("UPDATE affiliates")) {
            return [{ affectedRows: 1 }];
          }
          return [[]];
        }),
      };

      vi.doMock("@/lib/db", () => ({
        db: {
          $client: {
            getConnection: vi.fn(async () => mockConn),
            execute: vi.fn(async (sql: string, params?: unknown[]) => {
              queries.push({ sql, params });
              if (sql.includes("SELECT id, status FROM affiliates WHERE id = ?")) {
                return [[{ id: "aff-dead", status: "deactivated" }]];
              }
              if (sql.includes("INSERT INTO affiliates")) {
                const err = Object.assign(new Error("Duplicate entry 'a@b.com'"), { code: "ER_DUP_ENTRY" });
                throw err;
              }
              return [[]];
            }),
          },
        },
      }));

      const { requestPayout, reviewAffiliate, adminCreateAffiliate } = await import("@/services/affiliate/affiliate-service");
      const { commissionService } = await import("@/services/affiliate/commission-service");

      // Rounded <= 0 rejected (0.001 rounds to 0.00)
      await expect(requestPayout("aff-1", 0.001)).rejects.toMatchObject({ status: 400 });

      // Below min_payout rejected
      await expect(requestPayout("aff-1", 10)).rejects.toMatchObject({ status: 400 });

      // Deactivated affiliate cannot be reactivated
      await expect(reviewAffiliate("aff-dead", "active", "admin-1")).rejects.toMatchObject({ status: 409 });

      // Duplicate entry (uppercase "Duplicate" / ER_DUP_ENTRY) mapped to 409 ConflictError
      await expect(adminCreateAffiliate({ email: "a@b.com", nickname: "Bob", rate: 0 })).rejects.toMatchObject({ status: 409 });

      // Suspended affiliate blocked in processExit
      mockConn.execute.mockImplementationOnce(async () => [[{ id: "aff-susp", balance: "50.00", min_payout: "10.00", status: "suspended", total_paid: "0.00" }]]);
      await expect(commissionService.processExit("aff-susp")).rejects.toMatchObject({ status: 409 });

      vi.doUnmock("@/lib/db");
    });

    it("increments affiliates.total_paid and passes Date (not ISO string) in approvePayout", async () => {
      vi.resetModules();
      const executed: Array<{ sql: string; params?: unknown[] }> = [];
      const mockConn = {
        beginTransaction: vi.fn(async () => {}),
        commit: vi.fn(async () => {}),
        rollback: vi.fn(async () => {}),
        release: vi.fn(() => {}),
        execute: vi.fn(async (sql: string, params?: unknown[]) => {
          executed.push({ sql, params });
          if (sql.includes("FROM referrals WHERE id = ?")) {
            return [[{ id: "ref-1", affiliate_id: "aff-1", commission: "35.50" }]];
          }
          if (sql.includes("UPDATE referrals SET status = ?")) {
            return [{ affectedRows: 1 }];
          }
          if (sql.includes("SELECT id, total_paid FROM affiliates")) {
            return [[{ id: "aff-1", total_paid: "100.00" }]];
          }
          return [{ affectedRows: 1 }];
        }),
      };

      vi.doMock("@/lib/db", () => ({
        db: {
          $client: {
            getConnection: vi.fn(async () => mockConn),
            execute: vi.fn(async () => [[{ id: "ref-1", status: "paid" }]]),
          },
        },
      }));

      const { approvePayout } = await import("@/services/affiliate/affiliate-service");
      await approvePayout("ref-1");

      const refUpdate = executed.find((q) => q.sql.includes("UPDATE referrals SET status = ?"));
      expect(refUpdate?.params?.[1]).toBeInstanceOf(Date);
      const totalPaidUpdate = executed.find((q) => q.sql.includes("UPDATE affiliates SET total_paid = ?"));
      expect(totalPaidUpdate?.params?.[0]).toBe("135.50");

      vi.doUnmock("@/lib/db");
    });
  });

  describe("P0-4 & P1-8 & P2-14: Coupon toggle, expires_at, starts_at, customer_segment, validation & campaign stats", () => {
    it("validates coupon fields strictly (type, value bounds, min_order_amount, usage_limit, window)", () => {
      expect(() => validateCouponFields({ type: "percentage", value: 150 }, { requireCore: true })).toThrow();
      expect(() => validateCouponFields({ type: "percentage", value: 0 }, { requireCore: true })).toThrow();
      expect(() => validateCouponFields({ type: "fixed", value: -5 }, { requireCore: true })).toThrow();
      expect(() => validateCouponFields({ type: "fixed", value: 10, min_order_amount: -1 }, { requireCore: true })).toThrow();
      expect(() => validateCouponFields({ type: "fixed", value: 10, usage_limit: -2 }, { requireCore: true })).toThrow();
      expect(() =>
        validateCouponFields(
          { type: "fixed", value: 10, starts_at: "2026-12-10T00:00:00Z", expires_at: "2026-12-01T00:00:00Z" },
          { requireCore: true },
        ),
      ).toThrow();

      const ok = validateCouponFields(
        {
          type: "percentage",
          value: 20,
          min_order_amount: 50,
          max_discount: 15,
          usage_limit: 100,
          starts_at: "2026-12-01T00:00:00Z",
          expires_at: "2026-12-31T00:00:00Z",
        },
        { requireCore: true },
      );
      expect(ok.starts_at).toBeInstanceOf(Date);
      expect(ok.expires_at).toBeInstanceOf(Date);
      expect(ok.value).toBe("20.00");
    });

    it("supports is_active toggle, Date conversion for expires_at, starts_at & customer_segment checks", async () => {
      vi.resetModules();
      const updates: Array<Record<string, unknown>> = [];
      let couponRow: Record<string, unknown> = {
        id: "c-1",
        code: "VIP20",
        type: "percentage",
        value: "20.00",
        min_order_amount: "0.00",
        max_discount: null,
        usage_limit: 10,
        used_count: 0,
        starts_at: new Date("2030-01-01T00:00:00Z"),
        expires_at: new Date("2031-01-01T00:00:00Z"),
        is_active: true,
        customer_segment: "vip",
        created_at: new Date("2026-01-01T00:00:00Z"),
      };

      const makeSelectChain = () => {
        const chain = {
          from: () => chain,
          where: () => chain,
          for: () => chain,
          limit: async () => [couponRow],
        };
        return chain;
      };

      vi.doMock("@/lib/db", () => ({
        db: {
          select: () => makeSelectChain(),
          update: () => ({
            set: (vals: Record<string, unknown>) => ({
              where: async () => {
                updates.push(vals);
                couponRow = { ...couponRow, ...vals };
              },
            }),
          }),
          $client: {
            execute: vi.fn(async () => [[{
              coupon_id: "c-1",
              code: "VIP20",
              campaign_source: "email",
              campaign_name: "Holiday",
              used_count: "3",
              currency: "MZN",
              order_count: "2",
              total_gmv: "6356.00",
              total_discount: "635.60",
            }]]),
          },
        },
      }));

      const { updateCoupon, validateCoupon, consumeCouponInTransaction, getCouponCampaignStats } =
        await import("@/services/admin/coupon-service");

      // Toggle is_active + convert expires_at string to Date
      await updateCoupon("c-1", { is_active: false, expires_at: "2032-01-01T00:00:00Z" });
      expect(updates[0].is_active).toBe(false);
      expect(updates[0].expires_at).toBeInstanceOf(Date);

      // Empty update rejected
      await expect(updateCoupon("c-1", {})).rejects.toMatchObject({ status: 400 });

      // Reactivate for validation tests
      couponRow.is_active = true;

      // Rejects before starts_at
      const early = await validateCoupon("VIP20", 100, {
        customerSegment: "vip",
        now: new Date("2026-12-01T00:00:00Z"),
      });
      expect(early.valid).toBe(false);

      // Rejects wrong customer_segment after starts_at
      const wrongSeg = await validateCoupon("VIP20", 100, {
        customerSegment: "new",
        now: new Date("2030-06-01T00:00:00Z"),
      });
      expect(wrongSeg.valid).toBe(false);

      // Accepts matching customer_segment after starts_at
      const validRes = await validateCoupon("VIP20", 100, {
        customerSegment: "vip",
        now: new Date("2030-06-01T00:00:00Z"),
      });
      expect(validRes.valid).toBe(true);
      expect(validRes.discount).toBe(20);

      // consumeCouponInTransaction also enforces starts_at and customer_segment
      const mockTx = {
        select: () => makeSelectChain(),
        update: () => ({ set: () => ({ where: async () => {} }) }),
      } as never;
      await expect(
        consumeCouponInTransaction("c-1", mockTx, {
          customerSegment: "vip",
          now: new Date("2026-12-01T00:00:00Z"),
        }),
      ).rejects.toThrow("尚未开始");
      await expect(
        consumeCouponInTransaction("c-1", mockTx, {
          customerSegment: "new",
          now: new Date("2030-06-01T00:00:00Z"),
        }),
      ).rejects.toThrow("客户群体");

      // getCouponCampaignStats returns camelCase numeric fields with USD conversion
      const stats = await getCouponCampaignStats();
      expect(stats).toHaveLength(1);
      expect(stats[0].couponId).toBe("c-1");
      expect(stats[0].campaignSource).toBe("email");
      expect(stats[0].usedCount).toBe(3);
      expect(stats[0].orderCount).toBe(2);
      expect(stats[0].totalGmv).toBe(100); // 6356 MZN / 63.56 = 100 USD
      expect(stats[0].totalDiscount).toBe(10); // 635.60 MZN / 63.56 = 10 USD

      vi.doUnmock("@/lib/db");
    });

    it("wires campaign/segment/starts_at fields in POST /api/admin/coupons, batch cap in /batch, and batch inputs in UI", () => {
      const route = r("src/app/api/admin/coupons/route.ts");
      const batchRoute = r("src/app/api/admin/coupons/batch/route.ts");
      const page = r("src/app/admin/coupons/page.tsx");
      expect(route).toContain("campaign_source");
      expect(route).toContain("campaign_name");
      expect(route).toContain("customer_segment");
      expect(route).toContain("starts_at");
      expect(batchRoute).toContain("MAX_BATCH_COUPON_COUNT");
      expect(batchRoute).toContain("validateCouponFields");
      expect(page).toContain("batchType");
      expect(page).toContain("batchValue");
    });
  });

  describe("P0-5 & P1-7: Multi-currency conversion, cancelled/refunded exclusion & VIP farming prevention", () => {
    it("converts MZN and USD cleanly without summing raw face values", () => {
      const rates = { USD: 1, MZN: 63.56, EUR: 0.92 };
      expect(convertToUsd(6356, "MZN", rates)).toBeCloseTo(100, 2);
      expect(convertToUsd(100, "USD", rates)).toBe(100);

      const agg = aggregateCurrencyAmounts(
        [
          { currency: "MZN", amount: 6356 },
          { currency: "USD", amount: 50 },
        ],
        rates,
      );
      expect(agg.usdTotal).toBe(150);
      expect(agg.byCurrency).toEqual({ MZN: 6356, USD: 50 });

      const sqlExpr = buildUsdConversionSql("total_amount", "currency", rates);
      expect(sqlExpr).toContain("WHEN 'MZN' THEN (total_amount) / 63.56");
    });

    it("excludes cancelled and fully refunded orders in paidOrderCondition and subtracts refunded_total", () => {
      const cond = paidOrderCondition("o");
      expect(cond).toContain("COALESCE(o.status, '') != 'cancelled'");
      expect(cond).toContain("COALESCE(o.payment_status, '') != 'refunded'");
      expect(cond).toContain("COALESCE(o.financial_status, '') != 'refunded'");
      expect(netOrderRevenueExpr("o")).toContain("COALESCE(o.refunded_total, 0)");
    });

    it("normalizes MZN spend to USD cents in memberSpentCents so 6,400 MZN never counts as $6,400 USD", async () => {
      const mockExec = vi.fn(async () => [
        [{ currency: "MZN", spent: "6356.00" }],
      ]);
      const { memberSpentCents } = await import("@/services/promotions/member-pricing");
      const cents = await memberSpentCents(
        "user-mz",
        { select: vi.fn(), execute: mockExec } as never,
        { USD: 1, MZN: 63.56 },
      );
      expect(cents).toBe(10000); // $100.00 USD, NOT $6,356.00 USD!
    });

    it("uses pricing.spentCents in GET /api/memberships/me so displayed spend matches live discount tier", () => {
      const meRoute = r("src/app/api/memberships/me/route.ts");
      expect(meRoute).toContain("(pricing.spentCents / 100).toFixed(2)");
      expect(meRoute).toContain("COALESCE(status, '') != 'cancelled'");
    });
  });

  describe("P1-6: resolveStaffStoreScope across dashboard, sales, customers & export routes", () => {
    it("wires resolveStaffStoreScope in all 5 admin routes", () => {
      for (const rel of [
        "src/app/api/admin/dashboard/route.ts",
        "src/app/api/admin/sales/route.ts",
        "src/app/api/admin/customers/route.ts",
        "src/app/api/admin/customers/[id]/route.ts",
        "src/app/api/admin/customers/export/route.ts",
      ]) {
        expect(r(rel)).toContain("resolveStaffStoreScope");
      }
    });
  });

  describe("P2-10, P2-11, P2-12, P2-13, P2-14: Affiliates UI, Memberships PUT, Customer SQL, Traffic, Abandoned Cart, Reviews & Sales UI", () => {
    it("fixes Affiliates list email projection and UI flat field / Deactivated tab count", () => {
      const affSvc = r("src/services/affiliate/affiliate-service.ts");
      const affPage = r("src/app/admin/affiliates/page.tsx");
      expect(affSvc).toContain("COALESCE(u.email, a.email) AS email");
      expect(affPage).toContain("Deactivated ({deactivated.length})");
      expect(affPage).toContain("a.email || a.users?.email");
      expect(affPage).toContain("p.nickname || p.affiliate_nickname");
    });

    it("loads existing tier before assertWindow and validates min_total_spent >= 0 in PUT /api/admin/memberships", () => {
      const route = r("src/app/api/admin/memberships/route.ts");
      expect(route).toContain("Number(rest.min_total_spent) < 0");
      expect(route).toContain("existing.discount_starts_at");
      expect(route).toContain("existing.discount_ends_at");
    });

    it("fixes customer fallback HAVING, export non-VIP filter on at_risk/lost, and getCustomerStats paidOrderCondition", () => {
      const custSvc = r("src/services/admin/customer-service.ts");
      const expRoute = r("src/app/api/admin/customers/export/route.ts");
      expect(custSvc).toContain("HAVING (MAX(buyer_email) LIKE ?");
      expect(custSvc).not.toContain("AND (MAX(buyer_email)");
      expect(expRoute).toContain("const nonVip =");
      expect(expRoute).toContain("at_risk:");
      expect(expRoute).toContain("lost:");
      expect(expRoute).toContain("${nonVip}");
      expect(custSvc).toContain("paidOrderCondition()");
    });

    it("clamps traffic days (1..365), aggregates in SQL GROUP BY / COUNT(DISTINCT), and uses paidOrderWhere()", () => {
      expect(clampTrafficDays(0)).toBe(1);
      expect(clampTrafficDays(-10)).toBe(1);
      expect(clampTrafficDays(999)).toBe(365);
      expect(clampTrafficDays(Number.NaN)).toBe(30);
      expect(clampTrafficDays(7)).toBe(7);

      const trafficSvc = r("src/services/admin/traffic-service.ts");
      const trafficRoute = r("src/app/api/admin/traffic/route.ts");
      expect(trafficSvc).toContain("COUNT(DISTINCT visitor_id)");
      expect(trafficSvc).toContain("GROUP BY path");
      expect(trafficSvc).toContain("paidOrderWhere()");
      expect(trafficRoute).toContain("Math.min(365, Math.max(1");
    });

    it("reads active DB email_templates in triggerAbandonedCartCheck, checks affectedRows in approveReview, and labels physical products in sales UI", async () => {
      const acSvc = r("src/services/notifications/abandoned-cart-service.ts");
      const salesPage = r("src/app/admin/sales/page.tsx");
      const dashSvc = r("src/services/admin/dashboard-service.ts");

      expect(acSvc).toContain("emailTemplates");
      expect(acSvc).toContain("eq(emailTemplates.is_active, true)");
      expect(salesPage).toContain('item.product_type === "physical"');
      expect(dashSvc).not.toContain(".toISOString()");

      // approveReview throws NotFoundError when affectedRows === 0
      vi.resetModules();
      vi.doMock("@/lib/db", () => ({
        db: {
          update: () => ({
            set: () => ({
              where: async () => [{ affectedRows: 0 }],
            }),
          }),
        },
      }));
      const { approveReview } = await import("@/services/review-service");
      await expect(approveReview("missing-id", true)).rejects.toMatchObject({ status: 404 });
      vi.doUnmock("@/lib/db");
    });
  });
});
