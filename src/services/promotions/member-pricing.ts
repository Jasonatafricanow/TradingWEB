import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db";
import { membershipTiers, userMemberships } from "@/storage/database/shared/schema";
import { parseMoneyToCents } from "@/services/orders/order-money";
import { convertToUsd } from "@/services/orders/paid-criteria";
import { getEffectiveExchangeRates } from "@/services/exchange-rate-service";
import { effectiveDiscountBps, percentToBps, resolveMemberTier, type TierRule } from "./money-rules";

type Executor = Pick<typeof db, "select" | "execute">;

export function toTierRule(row: typeof membershipTiers.$inferSelect): TierRule {
  return {
    id: row.id,
    level: row.level,
    minSpentCents: parseMoneyToCents(Number(row.min_total_spent ?? 0).toFixed(2)),
    discountBps: percentToBps(row.discount_percent),
    isActive: row.is_active,
    discountStartsAt: row.discount_starts_at ?? null,
    discountEndsAt: row.discount_ends_at ?? null,
  };
}

/**
 * Spend that counts toward a tier (normalized to USD cents):
 * paid, non-cancelled, non-fully-refunded orders (external + un-restored wallet minus partial refunds),
 * converted per order currency via effective exchange rates so foreign currency orders (e.g. MZN)
 * never inflate USD tier thresholds.
 */
export async function memberSpentCents(
  userId: string,
  executor: Executor = db,
  ratesOverride?: Record<string, number>,
): Promise<number> {
  const rates = ratesOverride ?? (await getEffectiveExchangeRates()).rates;

  let rows: Array<{ currency?: string | null; spent: string | number }> = [];
  try {
    const result = await executor.execute(sql`
      SELECT
        COALESCE(NULLIF(UPPER(o.currency), ''), 'USD') AS currency,
        COALESCE(SUM(
          GREATEST(
            0,
            COALESCE(o.total_amount, 0) - COALESCE(o.refunded_total, 0)
            + GREATEST(
                0,
                COALESCE(o.wallet_amount, 0) - COALESCE((
                  SELECT SUM(wt.amount)
                  FROM wallet_transactions wt
                  WHERE wt.order_id = o.id AND wt.type = 'restore'
                ), 0)
              )
          )
        ), 0) AS spent
      FROM orders o
      WHERE o.user_id = ${userId}
        AND o.payment_status = 'paid'
        AND COALESCE(o.financial_status, '') != 'refunded'
        AND COALESCE(o.status, '') != 'cancelled'
      GROUP BY COALESCE(NULLIF(UPPER(o.currency), ''), 'USD')`);
    rows = (result as unknown as [Array<{ currency?: string | null; spent: string | number }>])[0] ?? [];
  } catch {
    // Fallback if wallet_transactions table is unavailable in legacy/minimal schemas
    const result = await executor.execute(sql`
      SELECT
        COALESCE(NULLIF(UPPER(o.currency), ''), 'USD') AS currency,
        COALESCE(SUM(
          GREATEST(0, COALESCE(o.total_amount, 0) + COALESCE(o.wallet_amount, 0) - COALESCE(o.refunded_total, 0))
        ), 0) AS spent
      FROM orders o
      WHERE o.user_id = ${userId}
        AND o.payment_status = 'paid'
        AND COALESCE(o.financial_status, '') != 'refunded'
        AND COALESCE(o.status, '') != 'cancelled'
      GROUP BY COALESCE(NULLIF(UPPER(o.currency), ''), 'USD')`);
    rows = (result as unknown as [Array<{ currency?: string | null; spent: string | number }>])[0] ?? [];
  }

  let usdTotal = 0;
  for (const row of rows) {
    const spent = Number(row.spent ?? 0);
    if (!Number.isFinite(spent) || spent <= 0) continue;
    usdTotal += convertToUsd(spent, row.currency, rates);
  }
  return Math.max(0, Math.round(usdTotal * 100));
}

export interface MemberPricing {
  tier: TierRule | null;
  tierName: string | null;
  discountBps: number;
  spentCents: number;
  assignedUntil: Date | null;
}

export async function loadMemberPricing(userId: string, now = new Date(), executor: Executor = db): Promise<MemberPricing> {
  const [tierRows, [membership], spentCents] = await Promise.all([
    executor.select().from(membershipTiers),
    executor.select().from(userMemberships).where(eq(userMemberships.user_id, userId)).limit(1),
    memberSpentCents(userId, executor),
  ]);
  const tiers = tierRows.map(toTierRule);
  const tier = resolveMemberTier({
    tiers,
    spentCents,
    assigned: membership ? { tierId: membership.assigned_tier_id ?? null, until: membership.assigned_until ?? null } : null,
    now,
  });
  return {
    tier,
    tierName: tier ? tierRows.find((row) => row.id === tier.id)?.name ?? null : null,
    discountBps: effectiveDiscountBps(tier, now),
    spentCents,
    assignedUntil: membership?.assigned_tier_id ? membership.assigned_until ?? null : null,
  };
}
