import { db } from '@/lib/db';
import { and, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import {
  customerAddresses,
  membershipTiers,
  orderItems,
  orders,
  products,
  userMemberships,
  walletCredits,
  wishlistItems,
} from '@/storage/database/shared/schema';
import {
  aggregateCurrencyAmounts,
  buildUsdConversionSql,
  netOrderRevenueExpr,
  paidOrderCondition,
} from '@/services/orders/paid-criteria';
import { getEffectiveExchangeRates } from '@/services/exchange-rate-service';

/** 根据订单数据计算客户分层（消费额以 USD 为基准） */
export function computeCustomerTier(params: {
  totalOrders: number;
  totalSpent: number;
  lastOrderAt: Date | string | null;
  createdAt: Date | string | null;
}): string {
  const { totalOrders, totalSpent, lastOrderAt } = params;
  const spent = Number(totalSpent) || 0;
  const ordersCount = Number(totalOrders) || 0;

  if (ordersCount === 0) return 'new';

  // VIP: 消费 ≥$500 USD 或 ≥5 单有效成交订单
  if (spent >= 500 || ordersCount >= 5) return 'vip';

  // Active: 30 天内有订单
  if (lastOrderAt) {
    const daysSinceLastOrder = Math.floor(
      (Date.now() - new Date(lastOrderAt).getTime()) / 86400000
    );
    if (daysSinceLastOrder <= 30) return 'active';

    // At Risk: 31-90 天未下单
    if (daysSinceLastOrder <= 90) return 'at_risk';

    // Lost: >90 天未下单
    return 'lost';
  }

  return 'new';
}

export async function listCustomers(options?: {
  limit?: number;
  offset?: number;
  search?: string;
  storeId?: string | null;
}) {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const m = await import('@/lib/demo/commerce');
    let rows = m.demoCustomers(12);
    if (options?.search) {
      const q = options.search.toLowerCase();
      rows = rows.filter((r) => r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q));
    }
    const lim = Math.min(200, Math.max(1, options?.limit ?? 50));
    const off = Math.max(0, options?.offset ?? 0);
    return { data: rows.slice(off, off + lim), total: rows.length, error: null } as never;
  }
  const limit = Math.min(200, Math.max(1, options?.limit ?? 50));
  const offset = Math.max(0, options?.offset ?? 0);
  const search = options?.search?.trim();
  const storeId = options?.storeId ?? null;
  const searchClause = search ? ` AND (u.email LIKE ? OR u.name LIKE ? OR u.id LIKE ?)` : '';
  const searchParams = search ? [`%${search}%`, `%${search}%`, `%${search}%`] : [];
  const storeExistsClause = storeId
    ? ` AND EXISTS (SELECT 1 FROM orders so WHERE so.user_id = u.id AND so.store_id = ?)`
    : '';
  const storeOrderClause = storeId ? ` AND o.store_id = ?` : '';
  const storeParams = storeId ? [storeId] : [];
  const paidO = paidOrderCondition('o');
  const netO = netOrderRevenueExpr('o');
  const { rates } = await getEffectiveExchangeRates();
  const usdO = buildUsdConversionSql(netO, 'o.currency', rates);

  try {
    try {
      const [countRows] = await db.$client.execute(
        `SELECT COUNT(*) AS total FROM users u WHERE 1=1${searchClause}${storeExistsClause}`,
        [...searchParams, ...storeParams],
      );
      const total = Number((countRows as Array<{ total: number | string }>)[0]?.total ?? 0);

      // Totals across every matching customer, grouped by currency & converted to USD.
      const [summaryRows] = await db.$client.execute(
        `SELECT COALESCE(NULLIF(UPPER(o.currency), ''), 'USD') AS currency,
                COUNT(o.id) AS orders,
                COALESCE(SUM(${netO}), 0) AS revenue
         FROM orders o
         JOIN users u ON u.id = o.user_id
         WHERE ${paidO}${storeOrderClause}${searchClause}
         GROUP BY COALESCE(NULLIF(UPPER(o.currency), ''), 'USD')`,
        [...storeParams, ...searchParams],
      );
      const parsedSummaryRows = (summaryRows as Array<{
        currency?: string;
        orders: number | string;
        revenue: number | string;
      }>) || [];
      const totalSummaryOrders = parsedSummaryRows.reduce((s, r) => s + Number(r.orders || 0), 0);
      const agg = aggregateCurrencyAmounts(
        parsedSummaryRows.map((r) => ({ currency: r.currency, amount: r.revenue })),
        rates,
      );
      const summary = {
        orders: totalSummaryOrders,
        revenue: agg.usdTotal,
        revenue_by_currency: agg.byCurrency,
        base_currency: 'USD' as const,
      };

      const [rows] = await db.$client.execute(
        `SELECT u.id AS user_id, u.email, u.name, u.created_at,
          COALESCE(p.tags, '') AS tags,
          COALESCE(agg.total_orders, 0) AS total_orders,
          CAST(COALESCE(agg.total_spent, 0) AS DECIMAL(12,2)) AS total_spent,
          agg.last_order_at AS last_order_at
        FROM users u
        LEFT JOIN profiles p ON u.email = p.email
        LEFT JOIN (
          SELECT o.user_id,
            COUNT(*) AS total_orders,
            COALESCE(SUM(${usdO}), 0) AS total_spent,
            MAX(o.created_at) AS last_order_at
          FROM orders o
          WHERE ${paidO}${storeOrderClause}
          GROUP BY o.user_id
        ) agg ON agg.user_id = u.id
        WHERE 1=1${searchClause}${storeExistsClause}
        ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
        [...storeParams, ...searchParams, ...storeParams, String(limit), String(offset)]
      );
      const data = ((rows as Record<string, unknown>[]) || []).map((row) => ({
        ...row,
        total_orders: Number(row.total_orders || 0),
        total_spent: Number(row.total_spent || 0),
        tier: computeCustomerTier({
          totalOrders: Number(row.total_orders || 0),
          totalSpent: Number(row.total_spent || 0),
          lastOrderAt: row.last_order_at as string | null,
          createdAt: row.created_at as string | null,
        }),
      }));
      return { data, total, summary, error: null };
    } catch {
      const paid = paidOrderCondition();
      const net = netOrderRevenueExpr();
      const usd = buildUsdConversionSql(net, 'currency', rates);
      const storeWhere = storeId ? ` AND store_id = ?` : '';
      const havingClause = search
        ? ` HAVING (MAX(buyer_email) LIKE ? OR MAX(buyer_name) LIKE ? OR user_id LIKE ?)`
        : '';
      const [countRows] = await db.$client.execute(
        `SELECT COUNT(*) AS total FROM (
          SELECT user_id FROM orders WHERE ${paid}${storeWhere}
          GROUP BY user_id${havingClause}
        ) t`,
        [...storeParams, ...searchParams],
      );
      const total = Number((countRows as Array<{ total: number | string }>)[0]?.total ?? 0);

      const [rows] = await db.$client.execute(
        `SELECT user_id AS user_id, MAX(buyer_email) AS email, MAX(buyer_name) AS name,
          COUNT(*) AS total_orders,
          CAST(COALESCE(SUM(${usd}), 0) AS DECIMAL(12,2)) AS total_spent,
          MIN(created_at) AS first_order_at, MAX(created_at) AS last_order_at
        FROM orders
        WHERE ${paid}${storeWhere}
        GROUP BY user_id${havingClause}
        ORDER BY last_order_at DESC LIMIT ? OFFSET ?`,
        [...storeParams, ...searchParams, String(limit), String(offset)]
      );
      const data = ((rows as Record<string, unknown>[]) || []).map((row) => ({
        ...row,
        total_orders: Number(row.total_orders || 0),
        total_spent: Number(row.total_spent || 0),
        tags: '',
        tier: computeCustomerTier({
          totalOrders: Number(row.total_orders || 0),
          totalSpent: Number(row.total_spent || 0),
          lastOrderAt: row.last_order_at as string | null,
          createdAt: row.first_order_at as string | null,
        }),
      }));
      return { data, total, error: null };
    }
  } catch {
    return { data: [], total: 0, error: null };
  }
}

export async function getCustomerDetail(
  userId: string,
  options?: { storeId?: string | null },
) {
  const storeId = options?.storeId ?? null;
  const paidO = paidOrderCondition('o');
  const netO = netOrderRevenueExpr('o');
  const storeFilterO = storeId ? ` AND o.store_id = ?` : '';
  const storeParams = storeId ? [storeId] : [];
  const { rates } = await getEffectiveExchangeRates();

  let user: Record<string, unknown> | null = null;
  try {
    const [rows] = await db.$client.execute(
      `SELECT u.id, u.id AS user_id, u.email, u.name, u.avatar_url, u.is_active, u.created_at, u.updated_at,
        COALESCE(NULLIF(p.phone, ''), u.phone) AS phone,
        p.whatsapp, p.display_name AS profile_name, p.locale, p.currency, COALESCE(p.tags, '') AS tags
      FROM users u
      LEFT JOIN profiles p ON u.email = p.email
      WHERE u.id = ? LIMIT 1`,
      [userId]
    );
    user = ((rows as Record<string, unknown>[])[0]) ?? null;
  } catch {
    const [rows] = await db.$client.execute(
      `SELECT user_id AS id, user_id, MAX(buyer_email) AS email, MAX(buyer_name) AS name,
        MAX(buyer_phone) AS phone, MIN(created_at) AS first_order_at, MAX(created_at) AS last_order_at
      FROM orders WHERE user_id = ?${storeId ? ' AND store_id = ?' : ''}
      GROUP BY user_id LIMIT 1`,
      [userId, ...storeParams]
    );
    user = ((rows as Record<string, unknown>[])[0]) ?? null;
  }
  if (!user) return null;

  // Strip password_hash defensively even if a mock returns extra fields
  if ('password_hash' in user) {
    delete user.password_hash;
  }

  // Fetch customer's orders (scoped by storeId when staff is store-bound)
  const orderWhere = storeId
    ? and(eq(orders.user_id, userId), eq(orders.store_id, storeId))
    : eq(orders.user_id, userId);

  const userOrders = await db.select().from(orders)
    .where(orderWhere)
    .orderBy(desc(orders.created_at));

  // Store-bound staff may only inspect customers who have orders in their store
  if (storeId && userOrders.length === 0) {
    return null;
  }

  // Aggregate paid non-cancelled non-refunded order stats grouped by currency
  const [statRows] = await db.$client.execute(
    `SELECT COALESCE(NULLIF(UPPER(o.currency), ''), 'USD') AS currency,
            COUNT(*) AS order_count,
            COALESCE(SUM(${netO}), 0) AS net_spent,
            MAX(o.created_at) AS last_order_at
     FROM orders o
     WHERE o.user_id = ? AND ${paidO}${storeFilterO}
     GROUP BY COALESCE(NULLIF(UPPER(o.currency), ''), 'USD')`,
    [userId, ...storeParams],
  );
  const parsedStats = (statRows as Array<{
    currency?: string;
    order_count: number | string;
    net_spent: number | string;
    last_order_at?: Date | string | null;
  }>) || [];
  const totalOrders = parsedStats.reduce((s, r) => s + Number(r.order_count || 0), 0);
  const spendAgg = aggregateCurrencyAmounts(
    parsedStats.map((r) => ({ currency: r.currency, amount: r.net_spent })),
    rates,
  );
  const lastOrderAt = parsedStats.reduce<Date | string | null>((latest, r) => {
    if (!r.last_order_at) return latest;
    if (!latest) return r.last_order_at;
    return new Date(r.last_order_at).getTime() > new Date(latest).getTime() ? r.last_order_at : latest;
  }, null);

  const tier = computeCustomerTier({
    totalOrders,
    totalSpent: spendAgg.usdTotal,
    lastOrderAt,
    createdAt: (user.created_at ?? user.first_order_at ?? null) as Date | string | null,
  });

  // Attach order_items to each order
  const orderIds = userOrders.map((o) => o.id).filter(Boolean);
  const itemsByOrder = new Map<string, Array<typeof orderItems.$inferSelect>>();
  if (orderIds.length > 0) {
    try {
      const items = await db.select().from(orderItems)
        .where(inArray(orderItems.order_id, orderIds));
      for (const item of items) {
        const list = itemsByOrder.get(item.order_id) ?? [];
        list.push(item);
        itemsByOrder.set(item.order_id, list);
      }
    } catch {
      // order_items lookup failure degrades gracefully to empty items
    }
  }
  const ordersWithItems = userOrders.map((o) => ({
    ...o,
    order_items: itemsByOrder.get(o.id) ?? [],
  }));

  // Fetch customer addresses
  let addresses: Array<typeof customerAddresses.$inferSelect> = [];
  try {
    addresses = await db.select().from(customerAddresses)
      .where(eq(customerAddresses.user_id, userId))
      .orderBy(desc(customerAddresses.is_default), desc(customerAddresses.created_at));
  } catch {
    addresses = [];
  }

  // Fetch membership + tier info
  let membership: Record<string, unknown> | null = null;
  try {
    const [m] = await db.select().from(userMemberships)
      .where(eq(userMemberships.user_id, userId))
      .limit(1);
    if (m) {
      const now = new Date();
      const activeAssignedId =
        m.assigned_tier_id && (!m.assigned_until || new Date(m.assigned_until) > now)
          ? m.assigned_tier_id
          : null;
      const effectiveTierId = activeAssignedId ?? m.tier_id ?? null;
      let tierRow: typeof membershipTiers.$inferSelect | null = null;
      if (effectiveTierId) {
        const [t] = await db.select().from(membershipTiers)
          .where(eq(membershipTiers.id, effectiveTierId))
          .limit(1);
        tierRow = t ?? null;
      }
      membership = {
        ...m,
        total_orders: totalOrders,
        total_spent: spendAgg.usdTotal.toFixed(2),
        tier: tierRow
          ? {
              id: tierRow.id,
              name: tierRow.name,
              level: tierRow.level,
              discount_percent: tierRow.discount_percent,
              badge_color: tierRow.badge_color,
            }
          : null,
      };
    }
  } catch {
    membership = null;
  }

  const info = {
    id: String(user.id ?? user.user_id ?? userId),
    user_id: String(user.user_id ?? user.id ?? userId),
    email: (user.email as string | null) ?? null,
    name: ((user.name ?? user.profile_name) as string | null) ?? null,
    phone: (user.phone as string | null) ?? null,
    whatsapp: (user.whatsapp as string | null) ?? null,
    avatar_url: (user.avatar_url as string | null) ?? null,
    locale: (user.locale as string | null) ?? null,
    currency: (user.currency as string | null) ?? null,
    tags: String(user.tags ?? ''),
    tier,
    total_orders: totalOrders,
    total_spent: spendAgg.usdTotal,
    spent_by_currency: spendAgg.byCurrency,
    base_currency: 'USD' as const,
    last_order_at: lastOrderAt,
    created_at: (user.created_at ?? user.first_order_at ?? null) as Date | string | null,
  };

  // Fetch active wallet credit summary
  let wallet = { balance: 0, active_lots: 0 };
  try {
    const now = new Date();
    const lots = await db
      .select({
        remaining: walletCredits.remaining,
      })
      .from(walletCredits)
      .where(
        and(
          eq(walletCredits.user_id, userId),
          isNull(walletCredits.revoked_at),
          or(isNull(walletCredits.expires_at), gt(walletCredits.expires_at, now)),
        ),
      );
    const activeLots = lots.filter((lot) => Number(lot.remaining) > 0);
    const balance = activeLots.reduce((sum, lot) => sum + (Number(lot.remaining) || 0), 0);
    wallet = {
      balance: Math.round(balance * 100) / 100,
      active_lots: activeLots.length,
    };
  } catch {
    wallet = { balance: 0, active_lots: 0 };
  }

  // Fetch wishlist items
  let wishlist: Array<{
    id: string;
    product_id: string;
    title: string;
    price: string;
    created_at: Date | string;
  }> = [];
  try {
    const wishRows = await db
      .select({
        id: wishlistItems.id,
        product_id: wishlistItems.product_id,
        title: products.title,
        price: products.price,
        created_at: wishlistItems.created_at,
      })
      .from(wishlistItems)
      .innerJoin(products, eq(wishlistItems.product_id, products.id))
      .where(eq(wishlistItems.user_id, userId))
      .orderBy(desc(wishlistItems.created_at))
      .limit(20);
    wishlist = wishRows;
  } catch {
    wishlist = [];
  }

  return {
    ...info,
    info,
    orders: ordersWithItems,
    membership,
    addresses,
    wallet,
    wishlist,
  };
}

export async function updateCustomerTags(userId: string, tags: string) {
  try {
    // Find the user's email first
    const [userRows] = await db.$client.execute(
      'SELECT email FROM users WHERE id = ? LIMIT 1',
      [userId]
    );
    const user = (userRows as { email?: string }[])[0];
    if (!user?.email) throw new Error('User not found');

    // profiles.email is non-unique; update existing row(s) instead of inserting duplicates.
    const [existingRows] = await db.$client.execute(
      'SELECT id FROM profiles WHERE email = ? LIMIT 1',
      [user.email]
    );
    if ((existingRows as { id?: string }[]).length > 0) {
      await db.$client.execute(
        'UPDATE profiles SET tags = ?, updated_at = NOW() WHERE email = ?',
        [tags, user.email]
      );
    } else {
      await db.$client.execute(
        'INSERT INTO profiles (id, email, tags, created_at) VALUES (UUID(), ?, ?, NOW())',
        [user.email, tags]
      );
    }
    return { success: true };
  } catch (error) {
    throw error;
  }
}

export async function getCustomerStats(options?: { storeId?: string | null }) {
  const storeId = options?.storeId ?? null;
  const storeClause = storeId ? ' AND store_id = ?' : '';
  const storeParams = storeId ? [storeId] : [];
  const paid = paidOrderCondition();
  const net = netOrderRevenueExpr();
  const { rates } = await getEffectiveExchangeRates();

  let total = 0;
  try {
    try {
      if (storeId) {
        const [totalRow] = await db.$client.execute(
          'SELECT COUNT(DISTINCT user_id) AS count FROM orders WHERE store_id = ?',
          [storeId],
        );
        total = Number((totalRow as Record<string, unknown>[])[0]?.count || 0);
      } else {
        const [totalRow] = await db.$client.execute('SELECT COUNT(*) AS count FROM users');
        total = Number((totalRow as Record<string, unknown>[])[0]?.count || 0);
      }
    } catch {
      // users table may not exist
    }

    const [ordersRow] = await db.$client.execute(
      `SELECT COUNT(DISTINCT user_id) AS count FROM orders WHERE created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) AND ${paid}${storeClause}`,
      storeParams,
    );
    const active = Number((ordersRow as Record<string, unknown>[])[0]?.count || 0);

    const [revenueRows] = await db.$client.execute(
      `SELECT COALESCE(NULLIF(UPPER(currency), ''), 'USD') AS currency,
              COALESCE(SUM(${net}), 0) AS total
       FROM orders
       WHERE ${paid}${storeClause}
       GROUP BY COALESCE(NULLIF(UPPER(currency), ''), 'USD')`,
      storeParams,
    );
    const agg = aggregateCurrencyAmounts(
      (revenueRows as Array<{ currency?: string; total?: number | string }>) || [],
      rates,
    );

    return {
      totalCustomers: total,
      activeCustomers: active,
      totalRevenue: agg.usdTotal,
      revenueByCurrency: agg.byCurrency,
      baseCurrency: 'USD' as const,
    };
  } catch (error) {
    throw error;
  }
}
