import { db } from '@/lib/db';
import { and, eq, desc, inArray } from 'drizzle-orm';
import { orders, refunds } from '@/storage/database/shared/schema';
import { paidOrderCondition } from '@/services/orders/paid-criteria';
import { markOrderPaidIfNotAlready } from '@/services/orders/order-service';
import { restoreInventoryForOrder } from '@/services/orders/order-stock-service';
import { addOrderTimeline } from '@/services/orders/order-timeline';
import { AuthError } from '@/services/auth/auth-middleware';
import { ConflictError } from '@/lib/errors';
import { formatCents, parseMoneyToCents } from '@/services/orders/order-money';
import { restoreWalletForOrder } from '@/services/promotions/wallet-service';
import { getProgramSettings } from '@/services/promotions/program-settings';
import { reverseCommissionForRefund } from '@/services/promotions/commission-ledger';

interface PaginationParams {
  page?: number;
  limit?: number;
  status?: string;
  search?: string;
  date_from?: string;
  date_to?: string;
  sort_by?: string;
  sort_order?: 'asc' | 'desc';
  view?: string;
  storeId?: string | null;
}

// P1-01 Saved Views:每个视图对应一段 WHERE 条件(orders 别名 o)
const PAID = paidOrderCondition('o');
const UNFULFILLED = "(o.fulfillment_status IS NULL OR o.fulfillment_status IN ('unfulfilled','partial'))";

export const ORDER_VIEWS: Record<string, string> = {
  // 历史行 payment_status/financial_status 可能为 NULL,用 COALESCE 避免三值逻辑漏行
  unpaid: `o.status = 'pending' AND COALESCE(o.payment_status,'unpaid') != 'paid' AND COALESCE(o.financial_status,'pending') != 'paid'`,
  paid_unfulfilled: `${PAID} AND o.status != 'cancelled' AND ${UNFULFILLED}`,
  to_ship: `${PAID} AND o.status != 'cancelled' AND ${UNFULFILLED} AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.delivery_method = 'shipping')`,
  processing: `o.status = 'processing'`,
  refunding: `EXISTS (SELECT 1 FROM refunds r WHERE r.order_id = o.id AND r.status IN ('pending','approved'))`,
  offline_pending: `o.payment_method IS NOT NULL AND o.payment_method NOT IN ('paypal','stripe') AND COALESCE(o.payment_status,'unpaid') != 'paid' AND o.status != 'cancelled'`,
  pos: `o.source = 'pos'`,
  // Maputo 本地配送视图
  today_delivery: `o.delivery_date IS NOT NULL AND o.delivery_date = CURDATE() AND o.status NOT IN ('cancelled','delivered','delivery_failed')`,
  delivering: `o.status = 'delivering'`,
  delivered: `o.status = 'delivered'`,
  delivery_failed: `o.status = 'delivery_failed'`,
};

interface PaginatedResult {
  data: Record<string, unknown>[];
  total: number;
  page: number;
  limit: number;
  total_pages: number;
}

export async function listAllOrders(storeId?: string | null) {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const m = await import('@/lib/demo/commerce');
    const demoRows = m.demoListOrders() as unknown as Record<string, unknown>[];
    const filtered = storeId ? demoRows.filter((row) => String(row.store_id || '') === storeId) : demoRows;
    return { data: filtered, error: null };
  }
  try {
    const query = db.select().from(orders);
    const data = storeId
      ? await query.where(eq(orders.store_id, storeId)).orderBy(desc(orders.created_at))
      : await query.orderBy(desc(orders.created_at));
    return { data: data || [], error: null };
  } catch (error) {
    return { data: [], error };
  }
}

export async function listOrdersPaginated(params: PaginationParams = {}): Promise<PaginatedResult> {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const m = await import('@/lib/demo/commerce');
    let rows = m.demoListOrders(undefined, params.status);
    if (params.storeId) {
      rows = rows.filter((o) => String((o as unknown as Record<string, unknown>).store_id || '') === params.storeId);
    }
    if (params.search) {
      const q = params.search.toLowerCase();
      rows = rows.filter((o) => o.order_no.toLowerCase().includes(q) || o.buyer_email.toLowerCase().includes(q) || o.buyer_name.toLowerCase().includes(q));
    }
    const limit = Math.max(1, params.limit || 20);
    const page = Math.max(1, params.page || 1);
    const total = rows.length;
    return { data: rows.slice((page-1)*limit, page*limit) as unknown as Record<string, unknown>[], total, page, limit, total_pages: Math.max(1, Math.ceil(total/limit)) };
  }
  const page = Math.max(1, params.page || 1);
  const limit = Math.min(100, Math.max(1, params.limit || 20));
  const offset = (page - 1) * limit;

  const conditions: string[] = [];
  const bindings: any[] = [];

  if (params.storeId) {
    conditions.push('o.store_id = ?');
    bindings.push(params.storeId);
  }

  if (params.view && params.view !== 'all' && ORDER_VIEWS[params.view]) {
    conditions.push(`(${ORDER_VIEWS[params.view]})`);
  }

  if (params.status && params.status !== 'all') {
    conditions.push('o.status = ?');
    bindings.push(params.status);
  }

  if (params.search) {
    conditions.push('(o.order_no LIKE ? OR o.buyer_email LIKE ? OR o.buyer_name LIKE ?)');
    const q = `%${params.search}%`;
    bindings.push(q, q, q);
  }

  if (params.date_from) {
    conditions.push('o.created_at >= ?');
    bindings.push(params.date_from);
  }

  if (params.date_to) {
    conditions.push('o.created_at <= ?');
    bindings.push(params.date_to + ' 23:59:59');
  }

  const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

  const sortWhitelist = ['created_at', 'total_amount', 'status', 'order_no', 'updated_at', 'buyer_email', 'buyer_name'];
  const sortBy = sortWhitelist.includes(params.sort_by || '') ? params.sort_by! : 'created_at';
  const sortOrder = params.sort_order === 'asc' ? 'ASC' : 'DESC';

  try {
    const [countRows] = await db.$client.execute(
      `SELECT COUNT(*) as total FROM orders o ${whereClause}`,
      bindings
    );
    const total = Number((countRows as Record<string, unknown>[])[0]?.total || 0);

    const [rows] = await db.$client.execute(
      `SELECT o.* FROM orders o ${whereClause} ORDER BY o.${sortBy} ${sortOrder} LIMIT ? OFFSET ?`,
      [...bindings, String(limit), String(offset)]
    );

    return {
      data: (rows as Record<string, unknown>[]) || [],
      total,
      page,
      limit,
      total_pages: Math.ceil(total / limit),
    };
  } catch (error) {
    throw error;
  }
}

/** 各 Saved View 的订单数,给列表页 Tab 角标用;并行执行,单视图失败降级为 0 */
export async function getOrderViewCounts(storeId?: string | null): Promise<Record<string, number>> {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const m = await import('@/lib/demo/commerce');
    const allRows = m.demoListOrders();
    const rows = storeId
      ? allRows.filter((o) => String((o as unknown as Record<string, unknown>).store_id || '') === storeId)
      : allRows;
    const paid = rows.filter((o) => o.payment_status === 'paid');
    return {
      unpaid: rows.filter((o) => o.status === 'pending').length,
      paid_unfulfilled: paid.filter((o) => o.status !== 'completed').length,
      to_ship: paid.filter((o) => o.order_items.some((i) => i.delivery_method === 'shipping')).length,
      processing: rows.filter((o) => o.status === 'processing').length,
      refunding: rows.filter((o) => o.has_refund).length,
      offline_pending: rows.filter((o) => !['paypal','stripe'].includes(o.payment_method) && o.payment_status !== 'paid').length,
      pos: 0, today_delivery: 2, delivering: 3, delivered: 126, delivery_failed: 1,
    };
  }
  const entries: [string, string | null][] = [['all', null], ...Object.entries(ORDER_VIEWS)];
  const results = await Promise.all(
    entries.map(async ([view, condition]) => {
      try {
        const whereParts = [condition, storeId ? 'o.store_id = ?' : null].filter(Boolean);
        const whereSql = whereParts.length > 0 ? ` WHERE ${whereParts.join(' AND ')}` : '';
        const [rows] = await db.$client.execute(
          `SELECT COUNT(*) as cnt FROM orders o${whereSql}`,
          storeId ? [storeId] : []
        );
        return [view, Number((rows as Record<string, unknown>[])[0]?.cnt || 0)] as const;
      } catch {
        // refunds/source 等依赖缺失时该视图计数降级为 0
        return [view, 0] as const;
      }
    })
  );
  return Object.fromEntries(results);
}

export async function getOrderStats(storeId?: string | null) {
  const { IS_DEMO_MODE } = await import("@/config/constants");
  if (IS_DEMO_MODE) {
    const m = await import("@/lib/demo/commerce");
    const demoOrders = m.demoListOrders();
    const total = demoOrders.length;
    const pending = demoOrders.filter((o) => ["pending", "paid", "processing"].includes(o.status)).length;
    const monthRevenue = demoOrders.reduce((s, o) => s + Number(o.total_amount || 0), 0);
    const byStatus = new Map<string, { status: string; count: number; revenue: number }>();
    for (const o of demoOrders) {
      const cur = byStatus.get(o.status) ?? { status: o.status, count: 0, revenue: 0 };
      cur.count += 1;
      cur.revenue += Number(o.total_amount || 0);
      byStatus.set(o.status, cur);
    }
    return {
      total,
      pending,
      todayOrders: Math.min(3, total),
      todayRevenue: Math.round((monthRevenue / Math.max(1, total)) * Math.min(3, total) * 100) / 100,
      monthOrders: total,
      monthRevenue: Math.round(monthRevenue * 100) / 100,
      statusBreakdown: Array.from(byStatus.values()),
    };
  }
  try {
    const storeWhere = storeId ? " WHERE store_id = ?" : "";
    const storeAnd = storeId ? " AND store_id = ?" : "";
    const storeParams = storeId ? [storeId] : [];

    const [totalRow] = await db.$client.execute(
      `SELECT COUNT(*) as total FROM orders${storeWhere}`,
      storeParams
    );
    const total = Number((totalRow as Record<string, unknown>[])[0]?.total || 0);

    const [pendingRow] = await db.$client.execute(
      `SELECT COUNT(*) as total FROM orders WHERE status IN ('pending','paid','processing')${storeAnd}`,
      storeParams
    );
    const pending = Number((pendingRow as Record<string, unknown>[])[0]?.total || 0);

    const [todayRow] = await db.$client.execute(
      `SELECT COUNT(*) as count, COALESCE(SUM(total_amount),0) as revenue FROM orders WHERE DATE(created_at) = CURDATE()${storeAnd}`,
      storeParams
    );
    const todayCount = Number((todayRow as Record<string, unknown>[])[0]?.count || 0);
    const todayRevenue = Number((todayRow as Record<string, unknown>[])[0]?.revenue || 0);

    const [monthRow] = await db.$client.execute(
      `SELECT COUNT(*) as count, COALESCE(SUM(total_amount),0) as revenue FROM orders WHERE YEAR(created_at) = YEAR(CURDATE()) AND MONTH(created_at) = MONTH(CURDATE())${storeAnd}`,
      storeParams
    );
    const monthCount = Number((monthRow as Record<string, unknown>[])[0]?.count || 0);
    const monthRevenue = Number((monthRow as Record<string, unknown>[])[0]?.revenue || 0);

    const [statusBreakdown] = await db.$client.execute(
      `SELECT status, COUNT(*) as count, COALESCE(SUM(total_amount),0) as revenue FROM orders${storeWhere} GROUP BY status ORDER BY count DESC`,
      storeParams
    );

    return {
      total,
      pending,
      todayOrders: todayCount,
      todayRevenue,
      monthOrders: monthCount,
      monthRevenue,
      statusBreakdown: (statusBreakdown as Record<string, unknown>[]) || [],
    };
  } catch (error) {
    throw error;
  }
}

export async function getAdminOrderDetail(orderId: string, allowedStoreId?: string | null) {
  try {
    const [orderRows] = await db.$client.execute(
      'SELECT * FROM orders WHERE id = ? LIMIT 1',
      [orderId]
    );
    const order = (orderRows as Record<string, unknown>[])[0];
    if (!order) return null;
    if (allowedStoreId && String(order.store_id || '') !== allowedStoreId) {
      throw new AuthError('Access denied for this store order', 403);
    }

    const [items] = await db.$client.execute(
      'SELECT * FROM order_items WHERE order_id = ?',
      [orderId]
    );

    let timeline: Record<string, unknown>[] = [];
    try {
      const [tlRows] = await db.$client.execute(
        'SELECT * FROM order_timeline WHERE order_id = ? ORDER BY created_at DESC LIMIT 50',
        [orderId]
      );
      timeline = (tlRows as Record<string, unknown>[]) || [];
    } catch {
      // timeline table may not exist yet
    }

    let refundRecords: Record<string, unknown>[] = [];
    try {
      const [rfRows] = await db.$client.execute(
        'SELECT * FROM refunds WHERE order_id = ? ORDER BY created_at DESC',
        [orderId]
      );
      refundRecords = (rfRows as Record<string, unknown>[]) || [];
    } catch {
      // refunds table may not exist yet
    }

    let shipmentRecords: Record<string, unknown>[] = [];
    try {
      const [shRows] = await db.$client.execute(
        'SELECT * FROM shipments WHERE order_id = ? ORDER BY created_at DESC',
        [orderId]
      );
      shipmentRecords = (shRows as Record<string, unknown>[]) || [];
    } catch {
      // shipments table may not exist yet
    }

    let customerOrders: Record<string, unknown>[] = [];
    const buyerEmail = order.buyer_email as string | null;
    const userId = order.user_id as string | null;

    if (buyerEmail || userId) {
      try {
        const storeFilterSql = allowedStoreId ? ' AND store_id = ?' : '';
        if (buyerEmail) {
          const [coRows] = await db.$client.execute(
            `SELECT id, order_no, status, total_amount, created_at FROM orders WHERE buyer_email = ? AND id != ?${storeFilterSql} ORDER BY created_at DESC LIMIT 10`,
            allowedStoreId ? [buyerEmail, orderId, allowedStoreId] : [buyerEmail, orderId]
          );
          customerOrders = (coRows as Record<string, unknown>[]) || [];
        } else if (userId) {
          const [coRows] = await db.$client.execute(
            `SELECT id, order_no, status, total_amount, created_at FROM orders WHERE user_id = ? AND id != ?${storeFilterSql} ORDER BY created_at DESC LIMIT 10`,
            allowedStoreId ? [userId, orderId, allowedStoreId] : [userId, orderId]
          );
          customerOrders = (coRows as Record<string, unknown>[]) || [];
        }
      } catch {
        // non-critical
      }
    }

    return {
      ...order,
      items: items || [],
      timeline: timeline || [],
      refunds: refundRecords,
      shipments: shipmentRecords,
      customer_orders: customerOrders || [],
    };
  } catch (error) {
    throw error;
  }
}

export async function updateAdminOrder(id: string, data: Record<string, unknown>) {
  const allowedStoreId =
    typeof data._allowed_store_id === 'string' && data._allowed_store_id
      ? data._allowed_store_id
      : null;
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const m = await import('@/lib/demo/commerce');
    const current = m.demoGetOrder(id);
    if (!current) return null;
    if (allowedStoreId && String((current as unknown as Record<string, unknown>).store_id || '') !== allowedStoreId) {
      throw new AuthError('Access denied for this store order', 403);
    }
    const nextStatus = typeof data.status === 'string' ? data.status : undefined;
    const nextPayment = typeof data.paymentStatus === 'string' && data.paymentStatus !== '' ? data.paymentStatus : undefined;
    if (nextPayment === 'paid' && (current.status === 'cancelled' || current.payment_status === 'refunded' || current.financial_status === 'refunded' || current.status === 'refunded')) {
      throw new ConflictError('已取消或已全额退款订单不能重新标记为已付款');
    }
    if (current.payment_status === 'paid' && nextPayment === 'unpaid') {
      throw new ConflictError('已付款订单不能直接降级为未付款');
    }
    const currentRecord = current as unknown as Record<string, unknown>;
    if (nextStatus === 'cancelled' && current.status !== 'cancelled' && (currentRecord.fulfillment_status === 'fulfilled' || current.status === 'delivered' || current.status === 'delivering')) {
      throw new ConflictError('已发货或已送达订单不能直接取消，请走退款流程');
    }
    // 标记已付款走统一管道，保证时间线与钱包/统计一致
    if (nextPayment === 'paid' && current.payment_status !== 'paid') {
      m.demoMarkOrderPaid(id);
    }
    if (nextStatus && nextStatus !== current.status) {
      const o = m.demoGetOrder(id)!;
      o.status = nextStatus;
      o.timeline.push({
        id: `${o.id}-t${o.timeline.length + 1}`,
        action: nextStatus,
        description: m.demoStatusNote(nextStatus),
        created_at: new Date().toISOString(),
      });
    }
    if (nextPayment && nextPayment !== 'paid') {
      const o = m.demoGetOrder(id)!;
      o.payment_status = nextPayment;
      o.financial_status = nextPayment;
    }
    return m.demoGetOrder(id) as never;
  }
  try {
    const [current] = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
    if (!current) return null;
    if (allowedStoreId && String(current.store_id || '') !== allowedStoreId) {
      throw new AuthError('Access denied for this store order', 403);
    }
    const operatorId = (data._operator_id as string) || null;
    const nextStatus = typeof data.status === 'string' && data.status ? data.status : undefined;
    const nextPaymentStatus = typeof data.paymentStatus === 'string' && data.paymentStatus ? data.paymentStatus : undefined;
    const nextFulfillmentStatus = typeof data.fulfillmentStatus === 'string' && data.fulfillmentStatus ? data.fulfillmentStatus : undefined;

    const isAlreadyRefunded =
      current.payment_status === 'refunded' ||
      current.financial_status === 'refunded' ||
      current.status === 'refunded';

    // 状态机守卫:不允许通过 PUT 裸写绕过业务约束
    if (nextPaymentStatus === 'paid') {
      if (current.status === 'cancelled') {
        throw new ConflictError('已取消订单不能标记为已付款');
      }
      if (isAlreadyRefunded) {
        throw new ConflictError('已全额退款订单不能重新标记为已付款');
      }
    }
    if (current.payment_status === 'paid' && nextPaymentStatus === 'unpaid') {
      throw new ConflictError('已付款订单不能直接降级为未付款,请走退款流程');
    }
    if (isAlreadyRefunded && nextPaymentStatus && nextPaymentStatus !== 'refunded') {
      throw new ConflictError('已全额退款订单不能修改付款状态');
    }

    const externalCents = parseMoneyToCents(String(current.total_amount ?? '0.00'));
    const walletCents = parseMoneyToCents(String(current.wallet_amount ?? '0.00'));
    const refundedCents = parseMoneyToCents(String(current.refunded_total ?? '0.00'));
    const isWalletOnlyPaid = current.payment_status === 'paid' && externalCents === 0 && walletCents > 0;

    if (nextStatus === 'cancelled' && current.status !== 'cancelled') {
      if (
        current.fulfillment_status === 'fulfilled' ||
        current.status === 'delivered' ||
        current.status === 'delivering'
      ) {
        throw new ConflictError('已发货/配送中/已送达订单不能直接取消,请走退款流程');
      }
      if (isWalletOnlyPaid && refundedCents > 0) {
        throw new ConflictError('订单已有退款记录,请通过退款流程处理');
      }
    }

    const effectivePaymentAfter = nextPaymentStatus ?? current.payment_status;
    const effectiveStatusAfter = nextStatus ?? current.status;
    if (
      (nextFulfillmentStatus === 'fulfilled' && current.fulfillment_status !== 'fulfilled') ||
      (nextStatus === 'delivering' && current.status !== 'delivering') ||
      (nextStatus === 'delivered' && current.status !== 'delivered')
    ) {
      if (
        effectivePaymentAfter !== 'paid' ||
        effectiveStatusAfter === 'cancelled' ||
        effectiveStatusAfter === 'refunded' ||
        effectiveStatusAfter === 'payment_conflict' ||
        current.financial_status === 'refunded'
      ) {
        throw new ConflictError('未付款、已取消、已退款或支付冲突订单不能发货或配送');
      }
    }

    const updates: Record<string, unknown> = {};
    if (nextStatus !== undefined) updates.status = nextStatus;
    if (nextPaymentStatus !== undefined) {
      // orders 表既有 payment_status 又有 financial_status —— 前端 GET 时显示
      // 的是 payment_status，所以这里必须同步写入两列，否则管理员保存后
      // 页面看不到变化。
      updates.payment_status = nextPaymentStatus;
      updates.financial_status = nextPaymentStatus;
    }
    if (nextFulfillmentStatus !== undefined) updates.fulfillment_status = nextFulfillmentStatus;
    if (data.notes !== undefined) updates.notes = data.notes;
    if (data.buyer_name !== undefined) updates.buyer_name = data.buyer_name;
    if (data.buyer_email !== undefined) updates.buyer_email = data.buyer_email;
    if (data.buyer_phone !== undefined) updates.buyer_phone = data.buyer_phone;
    if (data.payment_method !== undefined) updates.payment_method = data.payment_method || null;
    if (data.payment_id !== undefined) updates.payment_id = data.payment_id;
    updates.updated_at = new Date();

    // 敏感转换 1:改成已付款必须走统一 paid 管道(原子翻转 + 扣库存/优惠券/时间线),
    // 不允许 PUT 裸写字段绕过 P1-04 的副作用。
    if (nextPaymentStatus === 'paid' && current.payment_status !== 'paid') {
      const finalized = await markOrderPaidIfNotAlready(id, {
        payment_id: (data.payment_id as string) || `manual:${operatorId || 'admin'}`,
      });
      if (finalized.conflict) {
        throw new ConflictError('订单已进入支付冲突状态,需要人工处理');
      }
      // paid 管道已原子写入这几列,从裸更新里剔除
      delete updates.payment_status;
      delete updates.financial_status;
      delete updates.payment_id;
    }

    // 敏感转换 2:取消订单在单一 FOR UPDATE 事务内校验活跃退款、更新状态并原子回补钱包/佣金
    if (nextStatus === 'cancelled') {
      const transitionedToCancelled = await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(orders).where(eq(orders.id, id)).for('update').limit(1);
        if (!locked) return false;
        if (allowedStoreId && String(locked.store_id || '') !== allowedStoreId) {
          throw new AuthError('Access denied for this store order', 403);
        }
        if (locked.status === 'cancelled') {
          await tx.update(orders).set(updates).where(eq(orders.id, id));
          return false;
        }
        if (
          locked.fulfillment_status === 'fulfilled' ||
          locked.status === 'delivered' ||
          locked.status === 'delivering'
        ) {
          throw new ConflictError('已发货/配送中/已送达订单不能直接取消,请走退款流程');
        }

        const lockedExternalCents = parseMoneyToCents(String(locked.total_amount ?? '0.00'));
        const lockedWalletCents = parseMoneyToCents(String(locked.wallet_amount ?? '0.00'));
        const lockedRefundedCents = parseMoneyToCents(String(locked.refunded_total ?? '0.00'));
        const lockedIsWalletOnlyPaid = locked.payment_status === 'paid' && lockedExternalCents === 0 && lockedWalletCents > 0;
        if (lockedIsWalletOnlyPaid && lockedRefundedCents > 0) {
          throw new ConflictError('订单已有退款记录,请通过退款流程处理');
        }

        const [activeRefund] = await tx
          .select({ id: refunds.id, status: refunds.status })
          .from(refunds)
          .where(and(
            eq(refunds.order_id, id),
            inArray(refunds.status, ['pending', 'approved', 'returned', 'processing', 'completed']),
          ))
          .for('update')
          .limit(1);
        if (activeRefund) {
          throw new ConflictError('订单已有活跃退款记录,请通过退款流程处理');
        }

        const txUpdates: Record<string, unknown> = { ...updates };
        if (lockedIsWalletOnlyPaid) {
          const programs = await getProgramSettings(tx);
          await restoreWalletForOrder(id, tx, {
            graceDays: programs.wallet.restoreGraceDays,
            reason: `cancelled wallet order by staff ${operatorId ?? ''}`.trim(),
          });
          await reverseCommissionForRefund({
            order: locked,
            refundId: `cancel:${id}`,
            refundCents: lockedWalletCents,
            full: true,
          }, tx);
          txUpdates.payment_status = 'refunded';
          txUpdates.financial_status = 'refunded';
          txUpdates.refunded_total = formatCents(lockedWalletCents);
        } else if (locked.payment_status !== 'paid' && lockedWalletCents > 0) {
          const programs = await getProgramSettings(tx);
          await restoreWalletForOrder(id, tx, {
            graceDays: programs.wallet.restoreGraceDays,
            reason: `cancelled by staff ${operatorId ?? ''}`.trim(),
          });
        }

        await tx.update(orders).set(txUpdates).where(eq(orders.id, id));
        return true;
      });

      if (transitionedToCancelled) {
        try {
          await restoreInventoryForOrder(id, { operatorId, reason: '订单取消回补库存' });
        } catch (e) {
          console.error('[orders-service] restore inventory on cancel failed:', e);
        }
      }
    } else {
      await db.update(orders).set(updates).where(eq(orders.id, id));
    }

    // 状态变更时间线(以数据库当前值为旧值,不依赖前端传 _old_status)
    if (nextStatus !== undefined && nextStatus !== current.status) {
      await addOrderTimeline({
        order_id: id,
        action: 'status_change',
        description: `Status changed from ${current.status} to ${nextStatus}`,
        old_value: current.status,
        new_value: String(nextStatus),
        operator_id: operatorId,
      });
    }

    return await getAdminOrderDetail(id, allowedStoreId);
  } catch (error) {
    throw error;
  }
}
