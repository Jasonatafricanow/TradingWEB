import { db } from '@/lib/db';
import { and, eq, desc, inArray, isNull, ne, or } from 'drizzle-orm';
import { orders, refunds, shipments } from '@/storage/database/shared/schema';
import { randomUUID } from 'node:crypto';
import { markOrderPaidIfNotAlready } from '@/services/orders/order-service';
import { restoreInventoryForOrder } from '@/services/orders/order-stock-service';
import { addOrderTimeline } from '@/services/orders/order-timeline';
import { createRefund } from './refund-service';
import { logAction } from './audit-service';
import { recordDeliveryFailedEvent, sendCustomerOrderEmail } from '@/services/notifications/order-notification-service';
import { restoreWalletForOrder } from '@/services/promotions/wallet-service';
import { getProgramSettings } from '@/services/promotions/program-settings';
import { reverseCommissionForRefund } from '@/services/promotions/commission-ledger';
import { formatCents, parseMoneyToCents } from '@/services/orders/order-money';
import { AuthError } from '@/services/auth/auth-middleware';

// P1-03:订单状态变更全部动作化。每个动作写 order_timeline,
// 敏感动作(收款确认/取消/退款)另写 audit_logs。前端不允许随意 PATCH 字段。

export class OrderActionError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

type Operator = { id: string; allowedStoreId?: string | null };

function changedRows(result: unknown): number {
  return Number((result as unknown as [{ affectedRows?: number }])[0]?.affectedRows ?? 0);
}

async function getOrderRow(orderId: string) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  return order ?? null;
}

async function getOrderRowInScope(orderId: string, operator: Operator) {
  const order = await getOrderRow(orderId);
  if (!order) throw new OrderActionError('Order not found', 404);
  if (operator.allowedStoreId && String(order.store_id || '') !== operator.allowedStoreId) {
    throw new AuthError('Access denied for this store order', 403);
  }
  return order;
}

async function audit(operator: Operator, action: string, orderId: string, details: unknown) {
  try {
    await logAction({ userId: operator.id, action, entityType: 'order', entityId: orderId, details });
  } catch (e) {
    console.error('[order-actions] audit log failed:', e);
  }
}

/** 确认收款(线下/COD)。幂等:已 paid 的订单返回 changed=false */
export async function markPaidAction(orderId: string, operator: Operator) {
  const existing = await getOrderRowInScope(orderId, operator);
  if (existing.status === 'cancelled') throw new OrderActionError('已取消订单不能确认收款', 409);
  if (existing.payment_status === 'refunded' || existing.financial_status === 'refunded' || existing.status === 'refunded') {
    throw new OrderActionError('已全额退款订单不能重新确认收款', 409);
  }

  let finalized;
  try {
    finalized = await markOrderPaidIfNotAlready(orderId, {
      payment_id: `manual:${operator.id}`,
      source: 'admin_mark_paid',
      operator_id: operator.id,
      external_payment_confirmed: false,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Payment finalization failed';
    throw new OrderActionError(message, 409);
  }

  if (finalized.conflict) {
    throw new OrderActionError('订单已进入支付冲突状态，需要人工处理', 409);
  }
  if (!finalized.transitioned || !finalized.order) {
    return { order: finalized.order ?? existing, changed: false };
  }

  await audit(operator, 'order.mark_paid', orderId, {
    order_no: finalized.order.order_no,
    old_payment_status: existing.payment_status,
    new_payment_status: 'paid',
  });
  return { order: finalized.order, changed: true };
}

const ACTIVE_CANCEL_BLOCKING_REFUND_STATUSES = ['pending', 'approved', 'returned', 'processing', 'completed'] as const;

/** 取消订单;在单一 FOR UPDATE 事务内校验活跃退款、翻转状态并回补钱包，提交后幂等回补库存 */
export async function cancelAction(orderId: string, operator: Operator, reason?: string) {
  const txResult = await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update').limit(1);
    if (!order) throw new OrderActionError('Order not found', 404);
    if (operator.allowedStoreId && String(order.store_id || '') !== operator.allowedStoreId) {
      throw new AuthError('Access denied for this store order', 403);
    }
    if (order.status === 'cancelled') return { order, changed: false as const };
    if (order.fulfillment_status === 'fulfilled' || order.status === 'delivering' || order.status === 'delivered') {
      throw new OrderActionError('已发货/配送中/已送达订单不能直接取消,请走退款流程', 409);
    }

    const externalCents = parseMoneyToCents(String(order.total_amount ?? '0.00'));
    const walletCents = parseMoneyToCents(String(order.wallet_amount ?? '0.00'));
    const refundedCents = parseMoneyToCents(String(order.refunded_total ?? '0.00'));
    const isWalletOnlyPaid = order.payment_status === 'paid' && externalCents === 0 && walletCents > 0;
    if (isWalletOnlyPaid && refundedCents > 0) {
      throw new OrderActionError('订单已有退款记录,请通过退款流程处理', 409);
    }

    const [activeRefund] = await tx
      .select({ id: refunds.id, status: refunds.status })
      .from(refunds)
      .where(and(
        eq(refunds.order_id, orderId),
        inArray(refunds.status, [...ACTIVE_CANCEL_BLOCKING_REFUND_STATUSES]),
      ))
      .for('update')
      .limit(1);
    if (activeRefund) {
      throw new OrderActionError('订单已有活跃退款记录,请通过退款流程处理', 409);
    }

    const now = new Date();
    if (isWalletOnlyPaid) {
      const programs = await getProgramSettings(tx);
      await restoreWalletForOrder(orderId, tx, {
        graceDays: programs.wallet.restoreGraceDays,
        reason: `cancelled wallet order by staff ${operator.id ?? ''}`.trim(),
      });
      await reverseCommissionForRefund({
        order,
        refundId: `cancel:${orderId}`,
        refundCents: walletCents,
        full: true,
      }, tx);
      await tx.update(orders).set({
        status: 'cancelled',
        payment_status: 'refunded',
        financial_status: 'refunded',
        refunded_total: formatCents(walletCents),
        updated_at: now,
      }).where(eq(orders.id, orderId));
    } else {
      const cancelled = await tx.update(orders).set({ status: 'cancelled', updated_at: now })
        .where(and(
          eq(orders.id, orderId),
          or(isNull(orders.status), and(ne(orders.status, 'cancelled'), ne(orders.status, 'delivering'), ne(orders.status, 'delivered'))),
          or(isNull(orders.fulfillment_status), ne(orders.fulfillment_status, 'fulfilled')),
        ));
      if (changedRows(cancelled) < 1) return { order, changed: false as const };

      if (order.payment_status !== 'paid') {
        const programs = await getProgramSettings(tx);
        await restoreWalletForOrder(orderId, tx, {
          graceDays: programs.wallet.restoreGraceDays,
          reason: `cancelled by staff ${operator.id ?? ''}`.trim(),
        });
      }
    }

    return { order, changed: true as const };
  });

  if (!txResult.changed) {
    return { order: txResult.order, changed: false };
  }

  const order = txResult.order;
  try {
    await restoreInventoryForOrder(orderId, { operatorId: operator.id, reason: '订单取消回补库存' });
  } catch (e) {
    console.error('[order-actions] restore inventory failed:', e);
  }

  await addOrderTimeline({
    order_id: orderId,
    action: 'cancelled',
    description: reason || null,
    old_value: order.status,
    new_value: 'cancelled',
    operator_id: operator.id,
  });
  await audit(operator, 'order.cancel', orderId, { order_no: order.order_no, old_status: order.status, reason: reason || null });
  await sendCustomerOrderEmail(order, 'cancelled');

  return { order: await getOrderRow(orderId), changed: true };
}

/** 发货/履约完成;带运单号时同步创建 shipment */
export async function fulfillAction(
  orderId: string,
  operator: Operator,
  input: { tracking_number?: string; carrier?: string; notes?: string } = {}
) {
  const order = await getOrderRowInScope(orderId, operator);
  if (order.status === 'cancelled' || order.status === 'refunded' || order.status === 'payment_conflict') {
    throw new OrderActionError('当前状态订单不能发货', 409);
  }
  if (order.payment_status !== 'paid' || order.financial_status === 'refunded') {
    throw new OrderActionError('未付款或已退款订单不能发货', 409);
  }
  if (order.fulfillment_status === 'fulfilled') return { order, changed: false };

  const fulfilled = await db.update(orders).set({ fulfillment_status: 'fulfilled', updated_at: new Date() })
    .where(and(
      eq(orders.id, orderId),
      eq(orders.payment_status, 'paid'),
      or(isNull(orders.fulfillment_status), ne(orders.fulfillment_status, 'fulfilled')),
      or(isNull(orders.status), and(ne(orders.status, 'cancelled'), ne(orders.status, 'refunded'), ne(orders.status, 'payment_conflict'))),
    ));
  if (changedRows(fulfilled) < 1) return { order: await getOrderRow(orderId), changed: false };

  if (input.tracking_number) {
    await db.insert(shipments).values({
      id: randomUUID(),
      order_id: orderId,
      store_id: order.store_id ?? null,
      tracking_number: input.tracking_number,
      carrier: input.carrier ?? null,
      status: 'shipped',
      shipped_at: new Date(),
      notes: input.notes ?? null,
    });
  }

  await addOrderTimeline({
    order_id: orderId,
    action: 'fulfilled',
    description: input.tracking_number ? `发货,运单号 ${input.tracking_number}` : '标记为已履约',
    old_value: order.fulfillment_status,
    new_value: 'fulfilled',
    operator_id: operator.id,
  });
  await audit(operator, 'order.fulfill', orderId, {
    order_no: order.order_no,
    tracking_number: input.tracking_number || null,
    carrier: input.carrier || null,
  });
  await sendCustomerOrderEmail(order, 'shipped', { trackingNumber: input.tracking_number, carrier: input.carrier });

  return { order: await getOrderRow(orderId), changed: true };
}

/** 发起退款(创建 pending 退款单,审批仍走退款模块) */
export async function createRefundAction(
  orderId: string,
  operator: Operator,
  input: { amount: number | string; reason: string }
) {
  const order = await getOrderRowInScope(orderId, operator);

  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new OrderActionError('退款金额必须大于 0');
  const maxRefundCents =
    parseMoneyToCents(String(order.total_amount ?? '0.00')) +
    parseMoneyToCents(String(order.wallet_amount ?? '0.00'));
  if (parseMoneyToCents(amount.toFixed(2)) > maxRefundCents) {
    throw new OrderActionError('退款金额不能超过订单金额');
  }
  if (!input.reason || !input.reason.trim()) throw new OrderActionError('退款原因必填');

  const refund = await createRefund({
    order_id: orderId,
    amount: amount.toFixed(2),
    reason: input.reason.trim(),
    user_id: order.user_id,
    processed_by: operator.id,
    allowedStoreId: operator.allowedStoreId,
  });

  await addOrderTimeline({
    order_id: orderId,
    action: 'refund_created',
    description: `发起退款 ${amount.toFixed(2)} ${order.currency}:${input.reason.trim()}`,
    new_value: amount.toFixed(2),
    operator_id: operator.id,
  });
  // refund.create is audited inside the refund transaction (refund-service).
  return refund;
}

/** 内部备注(时间线流,含操作人和时间) */
export async function addNoteAction(orderId: string, operator: Operator, note: string) {
  await getOrderRowInScope(orderId, operator);
  if (!note || !note.trim()) throw new OrderActionError('备注内容必填');

  await addOrderTimeline({
    order_id: orderId,
    action: 'note',
    description: note.trim(),
    operator_id: operator.id,
  });
  return { ok: true };
}

/** 更新运单号:改最近一条 shipment,没有则创建 */
export async function updateTrackingAction(
  orderId: string,
  operator: Operator,
  input: { tracking_number: string; carrier?: string }
) {
  const order = await getOrderRowInScope(orderId, operator);
  if (!input.tracking_number || !input.tracking_number.trim()) {
    throw new OrderActionError('运单号必填');
  }
  const trackingNumber = input.tracking_number.trim();

  const [latest] = await db
    .select()
    .from(shipments)
    .where(eq(shipments.order_id, orderId))
    .orderBy(desc(shipments.created_at))
    .limit(1);

  if (latest) {
    await db
      .update(shipments)
      .set({
        tracking_number: trackingNumber,
        carrier: input.carrier ?? latest.carrier,
        updated_at: new Date(),
      })
      .where(eq(shipments.id, latest.id));
  } else {
    await db.insert(shipments).values({
      id: randomUUID(),
      order_id: orderId,
      store_id: order.store_id ?? null,
      tracking_number: trackingNumber,
      carrier: input.carrier ?? null,
      status: 'shipped',
      shipped_at: new Date(),
    });
  }

  await addOrderTimeline({
    order_id: orderId,
    action: 'tracking_updated',
    description: `运单号更新为 ${trackingNumber}`,
    old_value: latest?.tracking_number ?? null,
    new_value: trackingNumber,
    operator_id: operator.id,
  });
  await audit(operator, 'order.update_tracking', orderId, {
    order_no: order.order_no,
    old_tracking_number: latest?.tracking_number ?? null,
    tracking_number: trackingNumber,
    carrier: input.carrier ?? latest?.carrier ?? null,
  });

  return { ok: true, tracking_number: trackingNumber };
}

/** 标记为派送中 */
export async function markDeliveringAction(orderId: string, operator: Operator) {
  const order = await getOrderRowInScope(orderId, operator);
  if (order.status === 'delivering') return { order, changed: false };
  if (
    order.status === 'cancelled' ||
    order.status === 'delivered' ||
    order.status === 'refunded' ||
    order.status === 'payment_conflict'
  ) {
    throw new OrderActionError('当前状态订单不能配送', 409);
  }
  if (order.payment_status !== 'paid' || order.financial_status === 'refunded') {
    throw new OrderActionError('未付款或已退款订单不能配送', 409);
  }

  const moved = await db.update(orders).set({ status: 'delivering', updated_at: new Date() })
    .where(and(
      eq(orders.id, orderId),
      eq(orders.payment_status, 'paid'),
      or(isNull(orders.status), and(
        ne(orders.status, 'delivering'),
        ne(orders.status, 'cancelled'),
        ne(orders.status, 'delivered'),
        ne(orders.status, 'refunded'),
        ne(orders.status, 'payment_conflict'),
      )),
    ));
  if (changedRows(moved) < 1) return { order: await getOrderRow(orderId), changed: false };
  await addOrderTimeline({
    order_id: orderId, action: 'delivery', description: '开始配送',
    old_value: order.status, new_value: 'delivering', operator_id: operator.id,
  });
  await audit(operator, 'order.mark_delivering', orderId, { order_no: order.order_no, old_status: order.status });
  return { order: await getOrderRow(orderId), changed: true };
}

/** 标记为已送达 */
export async function markDeliveredAction(orderId: string, operator: Operator) {
  const order = await getOrderRowInScope(orderId, operator);
  if (order.status === 'delivered') return { order, changed: false };
  if (order.status === 'cancelled' || order.status === 'refunded' || order.status === 'payment_conflict') {
    throw new OrderActionError('当前状态订单不能标记送达', 409);
  }
  if (order.payment_status !== 'paid' || order.financial_status === 'refunded') {
    throw new OrderActionError('未付款或已退款订单不能标记送达', 409);
  }

  const moved = await db.update(orders).set({
    status: 'delivered', fulfillment_status: 'fulfilled', updated_at: new Date(),
  }).where(and(
    eq(orders.id, orderId),
    eq(orders.payment_status, 'paid'),
    or(isNull(orders.status), and(
      ne(orders.status, 'delivered'),
      ne(orders.status, 'cancelled'),
      ne(orders.status, 'refunded'),
      ne(orders.status, 'payment_conflict'),
    )),
  ));
  if (changedRows(moved) < 1) return { order: await getOrderRow(orderId), changed: false };
  await addOrderTimeline({
    order_id: orderId, action: 'delivery', description: '已送达',
    old_value: order.status, new_value: 'delivered', operator_id: operator.id,
  });
  await audit(operator, 'order.mark_delivered', orderId, { order_no: order.order_no, old_status: order.status });
  await sendCustomerOrderEmail(order, 'delivered');
  return { order: await getOrderRow(orderId), changed: true };
}

/** 标记为配送失败 */
export async function markDeliveryFailedAction(orderId: string, operator: Operator, reason?: string) {
  const order = await getOrderRowInScope(orderId, operator);
  if (order.status === 'delivery_failed') return { order, changed: false };
  if (
    order.status === 'cancelled' ||
    order.status === 'delivered' ||
    order.status === 'refunded' ||
    order.payment_status === 'refunded' ||
    order.financial_status === 'refunded'
  ) {
    throw new OrderActionError('当前状态订单不能标记配送失败', 409);
  }

  const moved = await db.update(orders).set({ status: 'delivery_failed', updated_at: new Date() })
    .where(and(
      eq(orders.id, orderId),
      or(isNull(orders.status), and(
        ne(orders.status, 'delivery_failed'),
        ne(orders.status, 'cancelled'),
        ne(orders.status, 'delivered'),
        ne(orders.status, 'refunded'),
      )),
    ));
  if (changedRows(moved) < 1) return { order: await getOrderRow(orderId), changed: false };
  await addOrderTimeline({
    order_id: orderId, action: 'delivery', description: `配送失败: ${reason || '未知原因'}`,
    old_value: order.status, new_value: 'delivery_failed', operator_id: operator.id,
  });
  await audit(operator, 'order.mark_delivery_failed', orderId, { order_no: order.order_no, old_status: order.status, reason: reason || null });
  await recordDeliveryFailedEvent(order, reason || null);
  return { order: await getOrderRow(orderId), changed: true };
}