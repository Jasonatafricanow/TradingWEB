import { db } from '@/lib/db';
import { toCsv } from '@/lib/csv';
import {
  convertToUsd,
  netOrderRevenueExpr,
  normalizeOrderCurrency,
  paidOrderCondition,
} from '@/services/orders/paid-criteria';
import { getEffectiveExchangeRates } from '@/services/exchange-rate-service';

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 86400000);
}

export interface CurrencySalesBreakdown {
  currency: string;
  revenue: number;
  orders: number;
  refunds: number;
}

export interface SalesSummary {
  totalRevenue: number;
  totalOrders: number;
  totalRefunds: number;
  refundRate: number;
  avgOrderValue: number;
  baseCurrency?: 'USD';
  byCurrency?: CurrencySalesBreakdown[];
}

export interface ProductRank {
  product_id: string;
  product_title: string;
  product_type: string;
  total_quantity: number;
  total_revenue: number;
  total_cost?: number;
  gross_profit?: number;
  margin_percent?: number | null;
  order_count: number;
}

export interface DeadStockItem {
  product_id: string;
  variant_id: string | null;
  product_title: string;
  variant_title: string | null;
  sku: string | null;
  stock_units: number;
  unit_cost: number;
  unit_price: number;
  tied_up_cost: number;
  retail_value: number;
  last_sold_at: string | null;
}

export interface RevenueTrendPoint {
  date: string;
  revenue: number;
  orders: number;
}

export interface ChannelBreakdown {
  source: string;
  label: string;
  total_revenue: number;
  total_orders: number;
  avg_order_value: number;
  revenue_share: number;
  by_currency?: Record<string, number>;
}

const CHANNEL_LABELS: Record<string, string> = {
  web: 'Online Store',
  pos: 'POS',
  import: 'Imported Orders',
  facebook: 'Facebook',
  instagram: 'Instagram',
  whatsapp: 'WhatsApp',
  direct: 'Direct Visit',
};

function normalizeChannel(value: unknown): string {
  const source = String(value ?? '').trim().toLowerCase();
  return source || 'web';
}

export async function getSalesSummary(days = 30, storeId?: string | null): Promise<SalesSummary> {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const m = await import('@/lib/demo/commerce');
    const series = m.demoRevenueSeries(days);
    const totalRevenue = series.reduce((s, d) => s + d.revenue, 0);
    const totalOrders = series.reduce((s, d) => s + d.orders, 0);
    const totalRefunds = Math.round(totalRevenue * 0.021);
    return {
      totalRevenue,
      totalOrders,
      totalRefunds,
      refundRate: totalRevenue > 0 ? Number((totalRefunds / totalRevenue).toFixed(4)) : 0,
      avgOrderValue: totalOrders > 0 ? Number((totalRevenue / totalOrders).toFixed(2)) : 0,
      baseCurrency: 'USD',
    };
  }
  const start = daysAgo(days);
  const { rates } = await getEffectiveExchangeRates();
  const storeFilter = storeId ? ' AND store_id = ?' : '';
  const storeFilterO = storeId ? ' AND o.store_id = ?' : '';
  const storeParams: Array<string> = storeId ? [storeId] : [];

  const [rows] = await db.$client.execute(
    `SELECT COALESCE(NULLIF(UPPER(currency), ''), 'USD') AS currency,
            COUNT(*) AS total_orders,
            COALESCE(SUM(${netOrderRevenueExpr()}), 0) AS total_revenue
     FROM orders
     WHERE created_at >= ? AND ${paidOrderCondition()}${storeFilter}
     GROUP BY COALESCE(NULLIF(UPPER(currency), ''), 'USD')`,
    [start, ...storeParams]
  );

  const byCurrencyMap = new Map<string, CurrencySalesBreakdown>();
  let totalOrders = 0;
  let totalRevenueUsd = 0;

  for (const row of (rows as Array<{ currency?: string; total_orders?: number | string; total_revenue?: number | string }>) || []) {
    const currency = normalizeOrderCurrency(row.currency);
    const ord = Number(row.total_orders || 0);
    const rev = Number(row.total_revenue || 0);
    totalOrders += ord;
    totalRevenueUsd += convertToUsd(rev, currency, rates);
    const existing = byCurrencyMap.get(currency) ?? { currency, revenue: 0, orders: 0, refunds: 0 };
    existing.orders += ord;
    existing.revenue = Math.round((existing.revenue + rev) * 100) / 100;
    byCurrencyMap.set(currency, existing);
  }

  // refunds 表在旧库可能不存在,查询失败时退款指标降级为 0
  let totalRefundsUsd = 0;
  try {
    const [refundRows] = await db.$client.execute(
      `SELECT COALESCE(NULLIF(UPPER(o.currency), ''), 'USD') AS currency,
              COALESCE(SUM(r.amount), 0) AS total_refunds
       FROM refunds r
       INNER JOIN orders o ON o.id = r.order_id
       WHERE r.created_at >= ? AND r.status IN ('approved','completed')${storeFilterO}
       GROUP BY COALESCE(NULLIF(UPPER(o.currency), ''), 'USD')`,
      [start, ...storeParams]
    );
    for (const row of (refundRows as Array<{ currency?: string; total_refunds?: number | string }>) || []) {
      const currency = normalizeOrderCurrency(row.currency);
      const ref = Number(row.total_refunds || 0);
      totalRefundsUsd += convertToUsd(ref, currency, rates);
      const existing = byCurrencyMap.get(currency) ?? { currency, revenue: 0, orders: 0, refunds: 0 };
      existing.refunds = Math.round((existing.refunds + ref) * 100) / 100;
      byCurrencyMap.set(currency, existing);
    }
  } catch {
    totalRefundsUsd = 0;
  }

  const totalRevenue = Math.round(totalRevenueUsd * 100) / 100;
  const totalRefunds = Math.round(totalRefundsUsd * 100) / 100;
  const grossRevenue = totalRevenue + totalRefunds;

  return {
    totalRevenue,
    totalOrders,
    totalRefunds,
    refundRate: grossRevenue > 0 ? totalRefunds / grossRevenue : 0,
    avgOrderValue: totalOrders > 0 ? Math.round((totalRevenue / totalOrders) * 100) / 100 : 0,
    baseCurrency: 'USD',
    byCurrency: Array.from(byCurrencyMap.values()),
  };
}

export async function getChannelBreakdown(days: number, storeId?: string | null): Promise<ChannelBreakdown[]> {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const m = await import('@/lib/demo/commerce');
    const total = m.demoRevenueSeries(days).reduce((s, d) => s + d.revenue, 0);
    const rows = [['web','Online Store',0.52],['pos','POS',0.18],['whatsapp','WhatsApp',0.12],['facebook','Facebook',0.09],['instagram','Instagram',0.06],['direct','Direct Visit',0.03]] as const;
    return rows.map(([source,label,share]) => { const rev = Math.round(total*share); const ord = Math.max(1,Math.round(rev/172)); return { source, label, total_revenue: rev, total_orders: ord, avg_order_value: Number((rev/ord).toFixed(2)), revenue_share: share }; });
  }
  const { rates } = await getEffectiveExchangeRates();
  const storeFilter = storeId ? ' AND store_id = ?' : '';
  const storeParams: Array<string> = storeId ? [storeId] : [];

  const [rows] = await db.$client.execute(
    `SELECT COALESCE(NULLIF(source, ''), 'web') AS source,
            COALESCE(NULLIF(UPPER(currency), ''), 'USD') AS currency,
            COUNT(*) AS total_orders,
            COALESCE(SUM(${netOrderRevenueExpr()}), 0) AS total_revenue
     FROM orders
     WHERE created_at >= ? AND ${paidOrderCondition()}${storeFilter}
     GROUP BY COALESCE(NULLIF(source, ''), 'web'), COALESCE(NULLIF(UPPER(currency), ''), 'USD')`,
    [daysAgo(days), ...storeParams]
  );

  const bySource = new Map<string, {
    source: string;
    label: string;
    total_revenue: number;
    total_orders: number;
    by_currency: Record<string, number>;
  }>();

  for (const r of (rows as Record<string, unknown>[]) || []) {
    const source = normalizeChannel(r.source);
    const currency = normalizeOrderCurrency(r.currency);
    const rawRev = Number(r.total_revenue || 0);
    const ord = Number(r.total_orders || 0);
    const existing = bySource.get(source) ?? {
      source,
      label: CHANNEL_LABELS[source] ?? source,
      total_revenue: 0,
      total_orders: 0,
      by_currency: {},
    };
    existing.total_orders += ord;
    existing.total_revenue += convertToUsd(rawRev, currency, rates);
    if (rawRev > 0) {
      existing.by_currency[currency] = Math.round(((existing.by_currency[currency] || 0) + rawRev) * 100) / 100;
    }
    bySource.set(source, existing);
  }

  const parsed = Array.from(bySource.values())
    .map((item) => {
      const rev = Math.round(item.total_revenue * 100) / 100;
      return {
        ...item,
        total_revenue: rev,
        avg_order_value: item.total_orders > 0 ? Math.round((rev / item.total_orders) * 100) / 100 : 0,
        revenue_share: 0,
      };
    })
    .sort((a, b) => b.total_revenue - a.total_revenue);

  const totalRevenue = parsed.reduce((sum, item) => sum + item.total_revenue, 0);
  return parsed.map((item) => ({
    ...item,
    revenue_share: totalRevenue > 0 ? item.total_revenue / totalRevenue : 0,
  }));
}

export async function getProductSalesRank(days: number, limit = 50, storeId?: string | null): Promise<ProductRank[]> {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const m = await import('@/lib/demo/commerce');
    return m.demoTopProducts(limit).map((p, idx) => {
      const rev = Number(p.revenue);
      const costRatio = 0.42 + ((idx % 5) * 0.06);
      const cost = Math.round(rev * costRatio * 100) / 100;
      const profit = Math.round((rev - cost) * 100) / 100;
      const margin = rev > 0 ? Math.round(((rev - cost) / rev) * 1000) / 10 : null;
      return {
        product_id: p.id,
        product_title: p.title,
        product_type: p.type,
        total_quantity: p.quantity,
        total_revenue: rev,
        total_cost: cost,
        gross_profit: profit,
        margin_percent: margin,
        order_count: p.orders,
      };
    });
  }
  const { rates } = await getEffectiveExchangeRates();
  const storeFilterO = storeId ? ' AND o.store_id = ?' : '';
  const storeParams: Array<string> = storeId ? [storeId] : [];

  const [rows] = await db.$client.execute(
    `SELECT oi.product_id, oi.product_title, oi.product_type,
            COALESCE(NULLIF(UPPER(o.currency), ''), 'USD') AS currency,
            SUM(oi.quantity) AS total_quantity,
            COALESCE(SUM(oi.subtotal), 0) AS total_revenue,
            COALESCE(SUM(oi.quantity * COALESCE(CAST(v.cost AS DECIMAL(12,2)), CAST(p.cost_price AS DECIMAL(12,2)), 0)), 0) AS total_cost,
            COUNT(DISTINCT oi.order_id) AS order_count
     FROM order_items oi
     JOIN orders o ON oi.order_id = o.id
     LEFT JOIN products p ON oi.product_id = p.id
     LEFT JOIN product_variants v ON oi.variant_id = v.id
     WHERE o.created_at >= ? AND ${paidOrderCondition('o')}${storeFilterO}
     GROUP BY oi.product_id, oi.product_title, oi.product_type, COALESCE(NULLIF(UPPER(o.currency), ''), 'USD')`,
    [daysAgo(days), ...storeParams]
  );

  const byProduct = new Map<string, ProductRank>();
  for (const r of (rows as Record<string, unknown>[]) || []) {
    const key = `${String(r.product_id ?? '')}::${String(r.product_title ?? '')}::${String(r.product_type ?? '')}`;
    const existing = byProduct.get(key) ?? {
      product_id: String(r.product_id ?? ''),
      product_title: String(r.product_title ?? ''),
      product_type: String(r.product_type ?? ''),
      total_quantity: 0,
      total_revenue: 0,
      total_cost: 0,
      order_count: 0,
    };
    existing.total_quantity += Number(r.total_quantity || 0);
    existing.total_revenue += convertToUsd(Number(r.total_revenue || 0), r.currency, rates);
    existing.total_cost = (existing.total_cost || 0) + Number(r.total_cost || 0);
    existing.order_count += Number(r.order_count || 0);
    byProduct.set(key, existing);
  }

  return Array.from(byProduct.values())
    .map((p) => {
      const rev = Math.round(p.total_revenue * 100) / 100;
      const cost = Math.round((p.total_cost || 0) * 100) / 100;
      const profit = Math.round((rev - cost) * 100) / 100;
      const margin = rev > 0 && cost > 0 ? Math.round(((rev - cost) / rev) * 1000) / 10 : null;
      return {
        ...p,
        total_revenue: rev,
        total_cost: cost,
        gross_profit: profit,
        margin_percent: margin,
      };
    })
    .sort((a, b) => b.total_revenue - a.total_revenue)
    .slice(0, Math.max(1, Math.trunc(limit)));
}

export async function getDeadStockItems(days = 30, limit = 50, storeId?: string | null): Promise<DeadStockItem[]> {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) return [];

  const cutoff = daysAgo(days);
  const invStoreFilter = storeId ? ' AND i.store_id = ?' : '';
  const ordStoreFilter = storeId ? ' AND o.store_id = ?' : '';
  const params: Array<Date | string> = [
    cutoff,
    ...(storeId ? [storeId] : []),
    ...(storeId ? [storeId] : []),
    ...(storeId ? [storeId] : []),
  ];

  const [rows] = await db.$client.execute(
    `SELECT
      i.product_id,
      i.variant_id,
      p.title AS product_title,
      v.title AS variant_title,
      COALESCE(v.sku, p.barcode) AS sku,
      SUM(i.stock) AS stock_units,
      COALESCE(CAST(v.cost AS DECIMAL(12,2)), CAST(p.cost_price AS DECIMAL(12,2)), 0) AS unit_cost,
      COALESCE(CAST(v.price AS DECIMAL(12,2)), CAST(p.price AS DECIMAL(12,2)), 0) AS unit_price,
      (
        SELECT MAX(o2.created_at)
        FROM order_items oi2
        JOIN orders o2 ON oi2.order_id = o2.id
        WHERE oi2.product_id = i.product_id
          AND (i.variant_id IS NULL OR oi2.variant_id = i.variant_id)
          AND ${paidOrderCondition('o2')}${storeId ? ' AND o2.store_id = ?' : ''}
      ) AS last_sold_at
    FROM inventory i
    JOIN products p ON i.product_id = p.id
    LEFT JOIN product_variants v ON i.variant_id = v.id
    WHERE i.stock > 0
      AND p.status = 'active'${invStoreFilter}
      AND NOT EXISTS (
        SELECT 1
        FROM order_items oi
        JOIN orders o ON oi.order_id = o.id
        WHERE oi.product_id = i.product_id
          AND (i.variant_id IS NULL OR oi.variant_id = i.variant_id)
          AND o.created_at >= ?
          AND ${paidOrderCondition('o')}${ordStoreFilter}
      )
    GROUP BY i.product_id, i.variant_id, p.title, v.title, COALESCE(v.sku, p.barcode), unit_cost, unit_price
    ORDER BY (SUM(i.stock) * unit_cost) DESC, SUM(i.stock) DESC
    LIMIT ?`,
    [
      ...(storeId ? [storeId] : []),
      ...(storeId ? [storeId] : []),
      cutoff,
      ...(storeId ? [storeId] : []),
      String(Math.max(1, Math.trunc(limit))),
    ],
  );
  void params;

  return ((rows as Record<string, unknown>[]) || []).map((r) => {
    const stockUnits = Number(r.stock_units || 0);
    const unitCost = Number(r.unit_cost || 0);
    const unitPrice = Number(r.unit_price || 0);
    return {
      product_id: String(r.product_id || ''),
      variant_id: r.variant_id ? String(r.variant_id) : null,
      product_title: String(r.product_title || ''),
      variant_title: r.variant_title ? String(r.variant_title) : null,
      sku: r.sku ? String(r.sku) : null,
      stock_units: stockUnits,
      unit_cost: Math.round(unitCost * 100) / 100,
      unit_price: Math.round(unitPrice * 100) / 100,
      tied_up_cost: Math.round(stockUnits * unitCost * 100) / 100,
      retail_value: Math.round(stockUnits * unitPrice * 100) / 100,
      last_sold_at: r.last_sold_at instanceof Date
        ? r.last_sold_at.toISOString()
        : r.last_sold_at ? String(r.last_sold_at) : null,
    };
  });
}

export async function getRevenueTrend(days: number, storeId?: string | null): Promise<RevenueTrendPoint[]> {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const m = await import('@/lib/demo/commerce');
    return m.demoRevenueSeries(days);
  }
  const { rates } = await getEffectiveExchangeRates();
  const storeFilter = storeId ? ' AND store_id = ?' : '';
  const storeParams: Array<string> = storeId ? [storeId] : [];

  const [rows] = await db.$client.execute(
    `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS date,
            COALESCE(NULLIF(UPPER(currency), ''), 'USD') AS currency,
            COUNT(*) AS orders,
            COALESCE(SUM(${netOrderRevenueExpr()}), 0) AS revenue
     FROM orders
     WHERE created_at >= ? AND ${paidOrderCondition()}${storeFilter}
     GROUP BY DATE_FORMAT(created_at, '%Y-%m-%d'), COALESCE(NULLIF(UPPER(currency), ''), 'USD')
     ORDER BY date ASC`,
    [daysAgo(days), ...storeParams]
  );

  const byDate = new Map<string, RevenueTrendPoint>();
  for (const r of (rows as Record<string, unknown>[]) || []) {
    const date = String(r.date ?? '');
    const existing = byDate.get(date) ?? { date, revenue: 0, orders: 0 };
    existing.orders += Number(r.orders || 0);
    existing.revenue += convertToUsd(Number(r.revenue || 0), r.currency, rates);
    byDate.set(date, existing);
  }

  return Array.from(byDate.values())
    .map((p) => ({ ...p, revenue: Math.round(p.revenue * 100) / 100 }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export async function exportSalesCsv(days: number, storeId?: string | null): Promise<string> {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const m = await import('@/lib/demo/commerce');
    const rows = m.demoRevenueSeries(days).map((d) => [d.date, String(d.revenue), String(d.orders)]);
    return toCsv([['date','revenue','orders'], ...rows]);
  }
  const [summary, ranks, channels] = await Promise.all([
    getSalesSummary(days, storeId),
    getProductSalesRank(days, 50, storeId),
    getChannelBreakdown(days, storeId),
  ]);

  const rows: unknown[][] = [
    ['Metric', 'Value'],
    ['Days', days],
    ['Base Currency', 'USD'],
    ['Total Revenue (USD)', summary.totalRevenue.toFixed(2)],
    ['Total Orders', summary.totalOrders],
    ['Avg Order Value (USD)', summary.avgOrderValue.toFixed(2)],
    ['Total Refunds (USD)', summary.totalRefunds.toFixed(2)],
    ['Refund Rate', `${(summary.refundRate * 100).toFixed(1)}%`],
    ...(summary.byCurrency && summary.byCurrency.length > 0
      ? [
          [],
          ['Currency', 'Net Revenue', 'Orders', 'Refunds'],
          ...summary.byCurrency.map((c) => [c.currency, c.revenue.toFixed(2), c.orders, c.refunds.toFixed(2)]),
        ]
      : []),
    [],
    ['Channel', 'Revenue (USD)', 'Orders', 'Avg Order Value (USD)', 'Revenue Share'],
    ...channels.map((c) => [
      c.label,
      c.total_revenue.toFixed(2),
      c.total_orders,
      c.avg_order_value.toFixed(2),
      `${(c.revenue_share * 100).toFixed(1)}%`,
    ]),
    [],
    ['Rank', 'Product ID', 'Product Title', 'Product Type', 'Total Quantity', 'Total Revenue (USD)', 'Order Count'],
    ...ranks.map((r, i) => [
      i + 1,
      r.product_id,
      r.product_title,
      r.product_type,
      r.total_quantity,
      r.total_revenue.toFixed(2),
      r.order_count,
    ]),
  ];

  return toCsv(rows);
}
