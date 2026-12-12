import { db } from '@/lib/db';
import { gte, and, eq, sql } from 'drizzle-orm';
import { pageViews, whatsappClicks, orders } from '@/storage/database/shared/schema';
import { paidOrderWhere } from '@/services/orders/paid-criteria';
import { randomUUID } from 'node:crypto';

export interface PageViewRecord {
  path: string
  title?: string
  referrer?: string
  visitor_id?: string
  user_agent?: string
  ip_anonymized?: string
  country?: string
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  utm_content?: string
}

export interface TrafficSummary {
  totalPv: number
  totalUv: number
  productPageViews: number
  topPages: { path: string; count: number; title?: string }[]
  dailyTrend: { date: string; pv: number; uv: number }[]
  referrers: { source: string; count: number }[]
  whatsappClicks: number
  uniqueWaVisitors: number
  conversionRate: number
  checkoutCount: number
  paidOrderCount: number
  funnelSteps: { label: string; count: number; rate: number }[]
}

export interface WhatsAppClickRecord {
  visitor_id?: string
  product_id?: string
  variant_id?: string
  path: string
  locale?: string
  referrer?: string
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  utm_content?: string
}

export function clampTrafficDays(days: number): number {
  if (!Number.isFinite(days)) return 30;
  return Math.min(365, Math.max(1, Math.trunc(days)));
}

export async function recordPageView(data: PageViewRecord) {
  await db.insert(pageViews).values({
    id: randomUUID(),
    path: data.path,
    title: data.title || null,
    referrer: data.referrer || null,
    visitor_id: data.visitor_id || null,
    user_agent: data.user_agent || null,
    ip_anonymized: data.ip_anonymized || null,
    country: data.country || null,
    utm_source: data.utm_source || null,
    utm_medium: data.utm_medium || null,
    utm_campaign: data.utm_campaign || null,
    utm_content: data.utm_content || null,
  });
}

export async function recordWhatsAppClick(data: WhatsAppClickRecord) {
  await db.insert(whatsappClicks).values({
    id: randomUUID(),
    visitor_id: data.visitor_id || null,
    product_id: data.product_id || null,
    variant_id: data.variant_id || null,
    path: data.path,
    locale: data.locale || null,
    referrer: data.referrer || null,
    utm_source: data.utm_source || null,
    utm_medium: data.utm_medium || null,
    utm_campaign: data.utm_campaign || null,
    utm_content: data.utm_content || null,
  });
}

export async function getTrafficSummary(days: number = 30, storeId: string | null = null): Promise<TrafficSummary> {
  const safeDays = clampTrafficDays(days);
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const m = await import('@/lib/demo/commerce');
    const trend = m.demoTrafficSeries(safeDays);
    const totalPv = trend.reduce((s, d) => s + d.pv, 0);
    const totalUv = trend.reduce((s, d) => s + d.uv, 0);
    const pages = m.demoPageRanking();
    const paidOrderCount = m.demoListOrders().filter((o) => o.payment_status === 'paid').length + 1180;
    const checkoutCount = Math.round(totalUv * 0.09);
    return {
      totalPv, totalUv,
      productPageViews: pages.filter((p) => p.page.startsWith('/products/')).reduce((s, p) => s + p.views, 0),
      topPages: pages.map((p) => ({ path: p.page, count: p.views, title: p.page })),
      dailyTrend: trend.map((d) => ({ date: d.date, pv: d.pv, uv: d.uv })),
      referrers: m.demoTrafficSources().map((s) => ({ source: s.name, count: s.value })),
      whatsappClicks: 1842, uniqueWaVisitors: 1130,
      conversionRate: Number(((paidOrderCount / Math.max(1, totalUv)) * 100).toFixed(2)),
      checkoutCount, paidOrderCount,
      funnelSteps: m.demoFunnelSteps(totalUv, checkoutCount, paidOrderCount),
    };
  }
  const since = new Date(Date.now() - safeDays * 86400000);
  const webOrderScope = storeId
    ? and(
      gte(orders.created_at, since),
      sql`(${orders.source} IS NULL OR ${orders.source} = 'web')`,
      eq(orders.store_id, storeId),
    )
    : and(
      gte(orders.created_at, since),
      sql`(${orders.source} IS NULL OR ${orders.source} = 'web')`,
    );

  const [
    [pvUvRows],
    [topPageRows],
    [dailyRows],
    [referrerRows],
    [prodRows],
    [waRows],
    [checkoutRow],
    [paidRow],
  ] = await Promise.all([
    db.$client.execute(
      `SELECT COUNT(*) AS pv, COUNT(DISTINCT visitor_id) AS uv
       FROM page_views
       WHERE created_at >= ?`,
      [since],
    ),
    db.$client.execute(
      `SELECT path, MAX(title) AS title, COUNT(*) AS count
       FROM page_views
       WHERE created_at >= ?
       GROUP BY path
       ORDER BY count DESC
       LIMIT 20`,
      [since],
    ),
    db.$client.execute(
      `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS date,
              COUNT(*) AS pv,
              COUNT(DISTINCT visitor_id) AS uv
       FROM page_views
       WHERE created_at >= ?
       GROUP BY DATE_FORMAT(created_at, '%Y-%m-%d')
       ORDER BY date ASC`,
      [since],
    ),
    db.$client.execute(
      `SELECT COALESCE(NULLIF(referrer, ''), '') AS referrer, COUNT(*) AS count
       FROM page_views
       WHERE created_at >= ?
       GROUP BY COALESCE(NULLIF(referrer, ''), '')`,
      [since],
    ),
    db.$client.execute(
      `SELECT COUNT(*) AS pv, COUNT(DISTINCT visitor_id) AS uv
       FROM page_views
       WHERE created_at >= ? AND path LIKE '/products/%'`,
      [since],
    ),
    db.$client.execute(
      `SELECT COUNT(*) AS clicks, COUNT(DISTINCT visitor_id) AS uv
       FROM whatsapp_clicks
       WHERE created_at >= ?`,
      [since],
    ),
    db.select({ count: sql<number>`count(*)` }).from(orders)
      .where(webOrderScope),
    db.select({ count: sql<number>`count(*)` }).from(orders)
      .where(and(webOrderScope, paidOrderWhere())),
  ]);

  const pvUv = ((pvUvRows as Array<{ pv?: number | string; uv?: number | string }>) || [])[0];
  const totalPv = Number(pvUv?.pv || 0);
  const uniqueVisitors = Number(pvUv?.uv || 0);

  const topPages = ((topPageRows as Array<{ path: string; title?: string | null; count: number | string }>) || [])
    .map((r) => ({
      path: String(r.path ?? ''),
      count: Number(r.count || 0),
      title: r.title ? String(r.title) : undefined,
    }));

  const dailyTrend = ((dailyRows as Array<{ date: string; pv: number | string; uv: number | string }>) || [])
    .map((r) => ({
      date: String(r.date ?? ''),
      pv: Number(r.pv || 0),
      uv: Number(r.uv || 0),
    }));

  const referrerCount = new Map<string, number>();
  for (const row of ((referrerRows as Array<{ referrer?: string; count?: number | string }>) || [])) {
    const count = Number(row.count || 0);
    let source = '直接访问';
    if (row.referrer) {
      try {
        source = new URL(row.referrer).hostname;
      } catch {
        source = '其他';
      }
    }
    referrerCount.set(source, (referrerCount.get(source) || 0) + count);
  }
  const referrers = Array.from(referrerCount.entries())
    .map(([source, count]) => ({ source, count }))
    .sort((a, b) => b.count - a.count);

  const prod = ((prodRows as Array<{ pv?: number | string; uv?: number | string }>) || [])[0];
  const productPageViews = Number(prod?.pv || 0);
  const uniqueProductViewers = Number(prod?.uv || 0);

  const wa = ((waRows as Array<{ clicks?: number | string; uv?: number | string }>) || [])[0];
  const waClicks = Number(wa?.clicks || 0);
  const uniqueWaVisitors = Number(wa?.uv || 0);

  const conversionRate = uniqueProductViewers > 0 ? (uniqueWaVisitors / uniqueProductViewers) * 100 : 0;
  const checkoutCount = Number(checkoutRow?.count || 0);
  const paidOrderCount = Number(paidRow?.count || 0);

  const funnelSteps = [
    { label: 'PV', count: totalPv, rate: 100 },
    { label: '商品页浏览', count: productPageViews, rate: totalPv > 0 ? Math.round((productPageViews / totalPv) * 10000) / 100 : 0 },
    { label: 'WhatsApp 点击', count: waClicks, rate: productPageViews > 0 ? Math.round((waClicks / productPageViews) * 10000) / 100 : 0 },
    { label: '下单', count: checkoutCount, rate: totalPv > 0 ? Math.round((checkoutCount / totalPv) * 10000) / 100 : 0 },
    { label: '已支付', count: paidOrderCount, rate: checkoutCount > 0 ? Math.round((paidOrderCount / checkoutCount) * 10000) / 100 : 0 },
  ];

  return {
    totalPv,
    totalUv: uniqueVisitors,
    productPageViews,
    topPages,
    dailyTrend,
    referrers,
    whatsappClicks: waClicks,
    uniqueWaVisitors,
    conversionRate: Math.round(conversionRate * 100) / 100,
    checkoutCount,
    paidOrderCount,
    funnelSteps,
  };
}
