import { db } from '@/lib/db';
import { eq, gte, and } from 'drizzle-orm';
import { orders } from '@/storage/database/shared/schema';
import { sql } from 'drizzle-orm';
import {
  aggregateCurrencyAmounts,
  convertToUsd,
  netOrderRevenueExpr,
  paidOrderCondition,
  paidOrderWhere,
} from '@/services/orders/paid-criteria';
import { getEffectiveExchangeRates } from '@/services/exchange-rate-service';

async function queryNumber(sqlText: string, params: Array<string | number | Date | null> = []): Promise<number> {
  const [rows] = await db.$client.execute(sqlText, params);
  const row = (rows as Record<string, unknown>[])[0];
  const value = row?.value ?? row?.count ?? row?.total ?? 0;
  return Number(value || 0);
}

async function queryRevenueByCurrency(
  sqlText: string,
  params: Array<string | number | Date | null>,
  rates: Record<string, number>,
): Promise<{ usdTotal: number; byCurrency: Record<string, number> }> {
  const [rows] = await db.$client.execute(sqlText, params);
  return aggregateCurrencyAmounts(
    (rows as Array<{ currency?: string; total?: string | number; value?: string | number }>) || [],
    rates,
  );
}

export async function getDashboardStats(options?: { storeId?: string | null }) {
  try {
    const storeId = options?.storeId ?? null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const startOfYear = new Date(today.getFullYear(), 0, 1);

    const { rates } = await getEffectiveExchangeRates();
    const paid = paidOrderCondition('o');
    const netO = netOrderRevenueExpr('o');
    const storeFilterO = storeId ? ' AND o.store_id = ?' : '';
    const storeFilterBare = storeId ? ' AND store_id = ?' : '';
    const storeParams: Array<string> = storeId ? [storeId] : [];

    // Today's / Monthly / Yearly orders & net USD-normalized revenue
    const todayWhere = storeId
      ? and(gte(orders.created_at, today), eq(orders.store_id, storeId))
      : and(gte(orders.created_at, today));
    const monthWhere = storeId
      ? and(gte(orders.created_at, startOfMonth), eq(orders.store_id, storeId))
      : and(gte(orders.created_at, startOfMonth));
    const monthPendingWhere = storeId
      ? and(gte(orders.created_at, startOfMonth), eq(orders.status, 'pending'), eq(orders.store_id, storeId))
      : and(gte(orders.created_at, startOfMonth), eq(orders.status, 'pending'));

    const [
      [todayOrders],
      todayRevAgg,
      [monthOrders],
      monthRevAgg,
      [monthPending],
      yearRevAgg,
      totalCustomers,
      recentOrders,
    ] = await Promise.all([
      db.select({ count: sql`count(*)` }).from(orders).where(todayWhere),
      queryRevenueByCurrency(
        `SELECT COALESCE(NULLIF(UPPER(o.currency), ''), 'USD') AS currency,
                COALESCE(SUM(${netO}), 0) AS total
         FROM orders o
         WHERE o.created_at >= ? AND ${paid}${storeFilterO}
         GROUP BY COALESCE(NULLIF(UPPER(o.currency), ''), 'USD')`,
        [today, ...storeParams],
        rates,
      ),
      db.select({ count: sql`count(*)` }).from(orders).where(monthWhere),
      queryRevenueByCurrency(
        `SELECT COALESCE(NULLIF(UPPER(o.currency), ''), 'USD') AS currency,
                COALESCE(SUM(${netO}), 0) AS total
         FROM orders o
         WHERE o.created_at >= ? AND ${paid}${storeFilterO}
         GROUP BY COALESCE(NULLIF(UPPER(o.currency), ''), 'USD')`,
        [startOfMonth, ...storeParams],
        rates,
      ),
      db.select({ count: sql`count(*)` }).from(orders).where(monthPendingWhere),
      queryRevenueByCurrency(
        `SELECT COALESCE(NULLIF(UPPER(o.currency), ''), 'USD') AS currency,
                COALESCE(SUM(${netO}), 0) AS total
         FROM orders o
         WHERE o.created_at >= ? AND ${paid}${storeFilterO}
         GROUP BY COALESCE(NULLIF(UPPER(o.currency), ''), 'USD')`,
        [startOfYear, ...storeParams],
        rates,
      ),
      storeId
        ? queryNumber('SELECT COUNT(DISTINCT user_id) AS value FROM orders WHERE store_id = ?', [storeId])
        : queryNumber('SELECT COUNT(*) AS value FROM users'),
      storeId
        ? db.select().from(orders).where(eq(orders.store_id, storeId)).orderBy(sql`created_at DESC`).limit(10)
        : db.select().from(orders).orderBy(sql`created_at DESC`).limit(10),
    ]);

    const unfulfilled = "(o.fulfillment_status IS NULL OR o.fulfillment_status IN ('unfulfilled','partial'))";
    const [
      pendingFulfillment,
      pendingRefunds,
      lowStockItems,
      failedImportJobs,
      historicalFailedImportJobs,
      runningImportSessions,
      todayPosRevAgg,
      offlinePendingOrders,
      todayDelivery,
      deliveryFailed,
      needsPtProducts,
      openTasks,
      overduePos,
    ] = await Promise.all([
      queryNumber(
        `SELECT COUNT(*) AS value
         FROM orders o
         WHERE ${paid}
           AND o.status != 'cancelled'
           AND ${unfulfilled}${storeFilterO}`,
        storeParams,
      ),
      storeId
        ? queryNumber(
            `SELECT COUNT(*) AS value
             FROM refunds r
             INNER JOIN orders o ON o.id = r.order_id
             WHERE r.status IN ('pending','approved') AND o.store_id = ?`,
            [storeId],
          )
        : queryNumber(
            "SELECT COUNT(*) AS value FROM refunds WHERE status IN ('pending','approved')"
          ),
      queryNumber(
        `SELECT COUNT(*) AS value
         FROM inventory inv
         INNER JOIN products p ON p.id = inv.product_id
         WHERE p.type = 'physical'
           AND COALESCE(p.publish_status, 'published') != 'archived'
           AND inv.stock <= inv.low_stock_threshold`
      ),
      queryNumber(
        "SELECT COUNT(*) AS value FROM import_sessions WHERE status = 'failed'"
      ),
      queryNumber(
        "SELECT COUNT(*) AS value FROM import_jobs WHERE status = 'failed'"
      ),
      queryNumber(
        "SELECT COUNT(*) AS value FROM import_sessions WHERE status IN ('open','running')"
      ),
      queryRevenueByCurrency(
        `SELECT COALESCE(NULLIF(UPPER(o.currency), ''), 'USD') AS currency,
                COALESCE(SUM(${netO}), 0) AS total
         FROM orders o
         WHERE o.source = 'pos'
           AND o.created_at >= ?
           AND ${paid}${storeFilterO}
         GROUP BY COALESCE(NULLIF(UPPER(o.currency), ''), 'USD')`,
        [today, ...storeParams],
        rates,
      ),
      queryNumber(
        `SELECT COUNT(*) AS value
         FROM orders o
         WHERE o.payment_method IS NOT NULL
           AND o.payment_method NOT IN ('paypal','stripe')
           AND COALESCE(o.payment_status,'unpaid') != 'paid'
           AND o.status != 'cancelled'${storeFilterO}`,
        storeParams,
      ),
      queryNumber(
        `SELECT COUNT(*) AS value FROM orders
         WHERE delivery_date = CURDATE()
           AND status NOT IN ('cancelled','delivered','delivery_failed')${storeFilterBare}`,
        storeParams,
      ),
      queryNumber(
        `SELECT COUNT(*) AS value FROM orders WHERE status = 'delivery_failed'${storeFilterBare}`,
        storeParams,
      ),
      queryNumber(
        `SELECT COUNT(*) AS value FROM products
         WHERE NULLIF(TRIM(COALESCE(title_pt, '')), '') IS NULL
            OR NULLIF(TRIM(COALESCE(description_pt, '')), '') IS NULL`
      ),
      queryNumber(
        `SELECT COUNT(*) AS value FROM admin_tasks WHERE status IN ('open', 'in_progress')${storeFilterBare}`,
        storeParams,
      ),
      queryNumber(
        `SELECT COUNT(*) AS value FROM pos_purchase_orders
         WHERE status IN ('ordered', 'partially_received')
           AND expected_arrival_at IS NOT NULL
           AND expected_arrival_at < NOW()${storeFilterBare}`,
        storeParams,
      ),
    ]);

    return {
      baseCurrency: 'USD' as const,
      todayOrders: Number(todayOrders?.count || 0),
      todayRevenue: todayRevAgg.usdTotal,
      todayRevenueByCurrency: todayRevAgg.byCurrency,
      monthOrders: Number(monthOrders?.count || 0),
      monthRevenue: monthRevAgg.usdTotal,
      monthRevenueByCurrency: monthRevAgg.byCurrency,
      monthPending: Number(monthPending?.count || 0),
      yearRevenue: yearRevAgg.usdTotal,
      yearRevenueByCurrency: yearRevAgg.byCurrency,
      totalCustomers,
      pendingFulfillment,
      pendingRefunds,
      lowStockItems,
      failedImportJobs,
      historicalFailedImportJobs,
      runningImportSessions,
      todayPosRevenue: todayPosRevAgg.usdTotal,
      todayPosRevenueByCurrency: todayPosRevAgg.byCurrency,
      offlinePendingOrders,
      todayDelivery,
      deliveryFailed,
      needsPtProducts,
      openTasks,
      overduePos,
      recentOrders,
    };
  } catch (error) {
    throw error;
  }
}

export async function getRevenueChart(days: number = 30, options?: { storeId?: string | null }) {
  try {
    const safeDays = Number.isFinite(days) && days > 0 ? Math.min(Math.trunc(days), 365) : 30;
    const storeId = options?.storeId ?? null;
    const since = new Date(Date.now() - safeDays * 86400000);
    const { rates } = await getEffectiveExchangeRates();
    const storeFilter = storeId ? ' AND store_id = ?' : '';
    const params: Array<Date | string> = storeId ? [since, storeId] : [since];

    const [rows] = await db.$client.execute(
      `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS date,
              COALESCE(NULLIF(UPPER(currency), ''), 'USD') AS currency,
              COUNT(*) AS orders,
              COALESCE(SUM(${netOrderRevenueExpr()}), 0) AS revenue
       FROM orders
       WHERE created_at >= ? AND ${paidOrderCondition()}${storeFilter}
       GROUP BY DATE_FORMAT(created_at, '%Y-%m-%d'), COALESCE(NULLIF(UPPER(currency), ''), 'USD')
       ORDER BY date ASC`,
      params,
    );

    const byDate = new Map<string, { date: string; orders: number; revenue: number }>();
    for (const r of (rows as Array<{ date: string; currency?: string; orders: number | string; revenue: number | string }>) || []) {
      const date = String(r.date ?? '');
      const existing = byDate.get(date) ?? { date, orders: 0, revenue: 0 };
      existing.orders += Number(r.orders || 0);
      existing.revenue += convertToUsd(Number(r.revenue || 0), r.currency, rates);
      byDate.set(date, existing);
    }

    const data = Array.from(byDate.values())
      .map((d) => ({ ...d, revenue: Math.round(d.revenue * 100) / 100 }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return { data, error: null };
  } catch (error) {
    return { data: [], error };
  }
}

// Keep paidOrderWhere re-exported reference clean if used elsewhere
export { paidOrderWhere };
