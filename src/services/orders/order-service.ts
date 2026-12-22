import { afterPosTransactionCommit, posTransaction } from "@/services/admin/pos-idempotency-service";
import { db } from '@/lib/db';
import { eq, desc, and, inArray, isNull, ne, or } from 'drizzle-orm';
import { orders, orderItems, products, productVariants, inventory, deliveryZones } from '@/storage/database/shared/schema';
import { computeZoneShipping } from '@/services/admin/delivery-zone-service';
import { recordOrderPayment } from './order-payment-service';
import { randomUUID } from 'node:crypto';
import { consumeCouponInTransaction, validateCoupon } from '@/services/admin/coupon-service';
import { ValidationError } from '@/lib/errors';
import { emptyToNull, dateOrNull } from '@/lib/sanitize';
import { OrderStatus, FinancialStatus, PaymentStatus } from '@/lib/enums';
import { deductInventoryForOrderInTransaction } from './order-stock-service';
import { insertOrderTimeline } from './order-timeline';
import { IS_DEMO_MODE } from '@/config/constants';
import * as demoCommerce from '@/lib/demo/commerce';
import { deliverQueuedEmailSafely, recordOrderPaidEvents, recordPaymentConflictEvent } from '@/services/notifications/order-notification-service';
import { getProgramSettings } from '@/services/promotions/program-settings';
import { loadMemberPricing } from '@/services/promotions/member-pricing';
import { combineDiscounts, walletShareCents } from '@/services/promotions/money-rules';
import { debitWalletForOrder, getWalletBalanceCents, restoreWalletForOrder } from '@/services/promotions/wallet-service';
import { accrueCommissionForPaidOrder, resolveCheckoutAffiliate } from '@/services/promotions/commission-ledger';
import { formatCents, parseMoneyToCents } from './order-money';
import type { DbTx } from './order-pricing-service';

/** 演示模式：把内存订单整形为与数据库行一致的形状 */
function demoShape(o: ReturnType<typeof demoCommerce.demoGetOrder>) {
  if (!o) return null;
  return { ...o, items: o.order_items, order_items: o.order_items };
}

/** Payment-ledger method (and label) for the share an order paid from the wallet. */
const WALLET_METHOD = 'wallet';

function walletLedgerEntry(orderId: string, amount: string, method: string, recordedBy: string | null) {
  return {
    orderId,
    channel: "storefront" as const,
    method,
    label: method,
    amount,
    reference: null,
    providerTransactionId: `wallet:${orderId}`,
    status: "recorded" as const,
    recordedBy,
  };
}

interface PricedOrderItem {
  id: string;
  order_id: string;
  product_id: string;
  variant_id: string | null;
  product_title: string;
  product_type: string;
  quantity: number;
  unit_price: string;
  subtotal: string;
  sku: string | null;
  delivery_method: string | null;
}

function generateOrderNo(): string {
  const now = new Date();
  const dateStr = now.getFullYear().toString() +
    String(now.getMonth() + 1).padStart(2, '0') +
    String(now.getDate()).padStart(2, '0');
  const random = Math.random().toString(36).substring(2, 8).toUpperCase();
  return 'ORD' + dateStr + random;
}

export async function createOrder(input: {
  user_id: string;
  items: { product_id: string; quantity: number; variant_id?: string | null; delivery_method?: string | null }[];
  buyer_email?: string;
  buyer_name?: string;
  buyer_phone?: string;
  payment_method?: string;
  coupon_code?: string;
  source?: string;
  delivery_zone_id?: string;
  shipping_cost?: string;
  delivery_date?: string;
  delivery_time_slot?: string;
  /** Pay what the wallet allows (program switch and cap apply). */
  use_wallet?: boolean;
  /** Referral code captured from ?ref= within the attribution window. */
  affiliate_code?: string;
}) {
  if (IS_DEMO_MODE) {
    return demoCommerce.demoCreateOrder(input) as never;
  }
  const orderId = randomUUID();
  const orderNo = generateOrderNo();
  const normalizedItems = input.items.map((item) => ({
    product_id: item.product_id,
    variant_id: item.variant_id || null,
    quantity: Math.max(1, Math.floor(Number(item.quantity) || 1)),
    delivery_method: item.delivery_method || null,
  }));

  if (normalizedItems.length === 0) {
    throw new Error('Order must include at least one item');
  }

  // ── COD 风控 ──
  const isOfflinePayment = input.payment_method && input.payment_method !== 'paypal' && input.payment_method !== 'stripe';
  if (isOfflinePayment) {
    // 1. 手机号必填
    if (!input.buyer_phone || !input.buyer_phone.trim()) {
      throw new Error('Phone number is required for offline payment methods');
    }
    // 2. 同一邮箱+手机号每天 COD 上限 3 单
    const phoneKey = input.buyer_phone.trim();
    const emailKey = (input.buyer_email || '').trim();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
const [countRows] = await db.$client.execute(
      `SELECT COUNT(*) as cnt FROM orders
       WHERE buyer_phone = ? AND buyer_email = ?
         AND payment_method NOT IN ('paypal','stripe')
         AND created_at >= ?
         AND status != 'cancelled'`,
      [phoneKey, emailKey, today]
    );
    const cnt = Number((countRows as { cnt: number }[])[0]?.cnt ?? 0);
    if (cnt >= 3) {
      throw new Error('Daily offline order limit reached for this phone/email');
    }
  }

  const pricedItems: PricedOrderItem[] = [];
  for (const item of normalizedItems) {
    const [product] = await db
      .select()
      .from(products)
      .where(and(eq(products.id, item.product_id), eq(products.status, 'active')))
      .limit(1);

    if (!product) {
      throw new Error(`Product not available: ${item.product_id}`);
    }

    // 检查该商品是否有变体，有变体则必须传 variant_id
    const productVariantsList = await db
      .select({ id: productVariants.id })
      .from(productVariants)
      .where(eq(productVariants.product_id, item.product_id))
      .limit(1);

    if (productVariantsList.length > 0 && !item.variant_id) {
      throw new ValidationError(`Product "${product.title}" has variants — please select a specific variant`);
    }

    let unitPrice = Number(product.price);
    let sku: string | null = null;

    // ── delivery_method 校验 ──
    const { parseDeliveryMethods } = await import("@/config/delivery-methods");
    const allowedMethods = parseDeliveryMethods(product.delivery_method);

    let finalDeliveryMethod: string | null = null;
    if (allowedMethods.length >= 2) {
      // 商品支持多种交付方式 → 必须显式选择
      if (!item.delivery_method) {
        throw new ValidationError(
          `Product "${product.title}" has multiple delivery methods — please select one`
        );
      }
      if (!allowedMethods.includes(item.delivery_method)) {
        throw new ValidationError(
          `"${item.delivery_method}" is not an allowed delivery method for "${product.title}". Allowed: ${allowedMethods.join(", ")}`
        );
      }
      finalDeliveryMethod = item.delivery_method;
    } else if (allowedMethods.length === 1) {
      // 只有一种交付方式 → 自动使用（除非用户显式传了且在列表中）
      if (item.delivery_method && !allowedMethods.includes(item.delivery_method)) {
        throw new ValidationError(
          `"${item.delivery_method}" is not an allowed delivery method for "${product.title}". Allowed: ${allowedMethods.join(", ")}`
        );
      }
      finalDeliveryMethod = item.delivery_method && allowedMethods.includes(item.delivery_method)
        ? item.delivery_method
        : allowedMethods[0];
    }
    // allowedMethods.length === 0 → finalDeliveryMethod = null

    if (item.variant_id) {
      const [variant] = await db
        .select()
        .from(productVariants)
        .where(and(eq(productVariants.id, item.variant_id), eq(productVariants.product_id, item.product_id)))
        .limit(1);

      if (!variant) {
        throw new Error(`Variant not available: ${item.variant_id}`);
      }
      unitPrice = Number(variant.price);
      sku = variant.sku || null;

      if (product.type === 'physical') {
        const stockRows = await db.select({ stock: inventory.stock }).from(inventory).where(and(
          eq(inventory.product_id, item.product_id),
          eq(inventory.variant_id, item.variant_id),
        ));
        const availableStock = stockRows.reduce((sum, row) => sum + Number(row.stock || 0), 0);
        if (availableStock < item.quantity) {
          throw new Error(`Insufficient stock for variant: ${item.variant_id}`);
        }
      }
    } else if (product.type === 'physical') {
      const stockRows = await db
        .select({ stock: inventory.stock })
        .from(inventory)
        .where(and(eq(inventory.product_id, item.product_id), isNull(inventory.variant_id)));
      const availableStock = stockRows.reduce((sum, row) => sum + Number(row.stock || 0), 0);

      if (availableStock < item.quantity) {
        throw new Error(`Insufficient stock for product: ${item.product_id}`);
      }
    }

    const subtotal = unitPrice * item.quantity;
    pricedItems.push({
      id: randomUUID(),
      order_id: orderId,
      product_id: item.product_id,
      variant_id: item.variant_id,
      product_title: product.title,
      product_type: product.type,
      quantity: item.quantity,
      unit_price: unitPrice.toFixed(2),
      subtotal: subtotal.toFixed(2),
      sku,
      delivery_method: finalDeliveryMethod,
    });
  }

  const subtotal = pricedItems.reduce((sum, item) => sum + Number(item.subtotal), 0);

  // ── Coupon ──
  let couponId: string | null = null;
  let discountAmount = 0;
  if (input.coupon_code && input.coupon_code.trim()) {
    const v = await validateCoupon(input.coupon_code.trim(), subtotal);
    if (!v.valid || !v.coupon || !Number.isFinite(v.discount) || !v.discount || v.discount <= 0) {
      throw new ValidationError('Coupon is no longer valid; review your order before retrying');
    }
    couponId = v.coupon.id;
    discountAmount = Math.min(v.discount, subtotal);
  }

  // ── Member discount (program switch, tier and its validity window) ──
  const programs = await getProgramSettings();
  const now = new Date();
  const merchandiseCents = Math.round(subtotal * 100);
  let memberTierId: string | null = null;
  let memberDiscountCents = 0;
  if (programs.membership.enabled) {
    const member = await loadMemberPricing(input.user_id, now);
    const combined = combineDiscounts({
      merchandiseCents,
      couponCents: Math.round(discountAmount * 100),
      memberBps: member.discountBps,
      stackMode: programs.membership.stackMode,
    });
    if (combined.memberCents > 0) {
      memberTierId = member.tier?.id ?? null;
      memberDiscountCents = combined.memberCents;
    }
    if (combined.couponCents === 0 && couponId) {
      // "best" mode: the member discount saves more, so the coupon is not used.
      couponId = null;
      discountAmount = 0;
    }
  }
  const memberDiscount = memberDiscountCents / 100;

  // Shipping is priced from the selected zone on the server; a client-sent
  // shipping_cost is ignored so the buyer cannot choose their own fee.
  let shippingCost = 0;
  const deliveryZoneId = emptyToNull(input.delivery_zone_id);
  if (deliveryZoneId) {
    const [zone] = await db.select().from(deliveryZones)
      .where(and(eq(deliveryZones.id, deliveryZoneId), eq(deliveryZones.is_active, true))).limit(1);
    if (!zone) throw new ValidationError('Delivery zone is not available');
    shippingCost = computeZoneShipping(zone, subtotal - discountAmount - memberDiscount);
  }
  const payableCents = Math.max(0, merchandiseCents - Math.round(discountAmount * 100) - memberDiscountCents + Math.round(shippingCost * 100));

  // ── Wallet share (re-checked under lock when debited) ──
  let walletCents = 0;
  if (input.use_wallet && programs.wallet.enabled) {
    walletCents = walletShareCents({
      payableCents,
      balanceCents: await getWalletBalanceCents(input.user_id, now),
      maxPercent: programs.wallet.maxPercent,
    });
  }
  const totalAmount = formatCents(payableCents - walletCents);
  const paidByWallet = walletCents > 0 && payableCents - walletCents === 0;

  // ── Affiliate attribution (validated now, commission decided when paid) ──
  const affiliateId = programs.affiliate.enabled
    ? await resolveCheckoutAffiliate(input.affiliate_code, input.user_id)
    : null;

  let finalizedOrder: typeof orders.$inferSelect | undefined;
  let confirmationEmailId: string | null = null;

  await posTransaction(async (tx) => {
    await tx.insert(orders).values({
      id: orderId,
      order_no: orderNo,
      user_id: input.user_id,
      source: input.source || 'web',
      delivery_zone_id: deliveryZoneId,
      shipping_cost: shippingCost.toFixed(2),
      delivery_date: dateOrNull(input.delivery_date),
      delivery_time_slot: emptyToNull(input.delivery_time_slot),
      status: OrderStatus.Pending,
      financial_status: FinancialStatus.Pending,
      payment_status: PaymentStatus.Unpaid,
      payment_method: paidByWallet ? 'wallet' : emptyToNull(input.payment_method),
      total_amount: totalAmount,
      buyer_email: emptyToNull(input.buyer_email),
      buyer_name: emptyToNull(input.buyer_name),
      buyer_phone: emptyToNull(input.buyer_phone),
      coupon_id: couponId,
      discount_amount: discountAmount > 0 ? discountAmount.toFixed(2) : null,
      member_tier_id: memberTierId,
      member_discount_amount: memberDiscountCents > 0 ? formatCents(memberDiscountCents) : null,
      wallet_amount: formatCents(walletCents),
      affiliate_id: affiliateId,
    });

    for (const item of pricedItems) {
      await tx.insert(orderItems).values(item);
    }
    // Throws (and rolls the order back) if the balance changed since it was read.
    await debitWalletForOrder(input.user_id, orderId, walletCents, tx, now);

    // Finalize in the same transaction so paid-by-wallet does not open a competing
    // db.transaction() while posTransaction already holds the uncommitted order lock.
    if (paidByWallet) {
      const finalized = await finalizeOrderPaidInTransaction(tx, orderId, {
        payment_id: `wallet:${orderId}`,
        source: 'wallet',
      });
      confirmationEmailId = finalized.confirmationEmailId;
      finalizedOrder = finalized.result.order ?? undefined;
    }
  });

  if (confirmationEmailId) {
    await afterPosTransactionCommit(() => deliverQueuedEmailSafely(confirmationEmailId));
  }

  if (finalizedOrder) {
    return finalizedOrder;
  }

  const [order] = await posTransaction(tx => tx.select().from(orders).where(eq(orders.id, orderId)).limit(1));
  return order;
}

/**
 * Cancels an unpaid order and gives its wallet share back, in one transaction.
 * Returns false when the order was not pending/unpaid (nothing changed).
 */
export async function cancelUnpaidOrder(orderId: string, reason: string): Promise<boolean> {
  const programs = await getProgramSettings();
  return db.transaction(async (tx) => {
    const result = await tx.update(orders).set({ status: 'cancelled', updated_at: new Date() })
      .where(and(
        eq(orders.id, orderId),
        eq(orders.status, 'pending'),
        or(isNull(orders.payment_status), ne(orders.payment_status, 'paid')),
      ));
    const changed = (result as unknown as [{ affectedRows: number }])[0]?.affectedRows ?? 0;
    if (changed < 1) return false;
    await restoreWalletForOrder(orderId, tx, { graceDays: programs.wallet.restoreGraceDays, reason });
    await insertOrderTimeline({
      order_id: orderId,
      action: 'cancelled',
      description: reason,
      old_value: 'pending',
      new_value: 'cancelled',
      operator_id: null,
    }, tx);
    return true;
  });
}

export async function getOrder(orderId: string) {
  if (IS_DEMO_MODE) return demoShape(demoCommerce.demoGetOrder(orderId)) as never;
  try {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order) return null;
    const items = await db.select().from(orderItems).where(eq(orderItems.order_id, orderId));
    return { ...order, items, order_items: items };
  } catch (error) {
    throw error;
  }
}

export async function getOrderByNo(orderNo: string) {
  if (IS_DEMO_MODE) return demoShape(demoCommerce.demoGetOrder(orderNo)) as never;
  try {
    const [order] = await db.select().from(orders).where(eq(orders.order_no, orderNo)).limit(1);
    if (!order) return null;
    const items = await db.select().from(orderItems).where(eq(orderItems.order_id, order.id));
    return { ...order, items, order_items: items };
  } catch (error) {
    throw error;
  }
}

export async function listUserOrders(userId: string, status?: string) {
  if (IS_DEMO_MODE) {
    const rows = demoCommerce.demoListOrders(userId, status).map((o) => demoShape(o));
    return { data: rows } as never;
  }
  try {
    const where = status
      ? and(eq(orders.user_id, userId), eq(orders.status, status))
      : eq(orders.user_id, userId);
    const data = await db.select().from(orders)
      .where(where)
      .orderBy(desc(orders.created_at));

    const orderIds = data.map((order) => order.id);
    const itemsByOrderId = new Map<string, Array<typeof orderItems.$inferSelect>>();
    if (orderIds.length > 0) {
      const batchedItems = await db
        .select()
        .from(orderItems)
        .where(inArray(orderItems.order_id, orderIds));
      for (const item of batchedItems) {
        const list = itemsByOrderId.get(item.order_id);
        if (list) list.push(item);
        else itemsByOrderId.set(item.order_id, [item]);
      }
    }
    const withItems = data.map((order) => {
      const items = itemsByOrderId.get(order.id) ?? [];
      return { ...order, items, order_items: items };
    });
    return { data: withItems, error: null };
  } catch (error) {
    return { data: [], error };
  }
}

export async function getOrderForPayment(orderId: string, userId: string) {
  const order = await getOrder(orderId);
  if (!order || order.user_id !== userId) return null;
  return order;
}

export async function updateOrderStatus(orderId: string, status?: string, financial_status?: string, fulfillment_status?: string, payment_status?: string, payment_id?: string) {
  if (IS_DEMO_MODE) {
    if (payment_status === 'paid' || financial_status === 'paid') {
      return demoCommerce.demoMarkOrderPaid(orderId) as never;
    }
    if (status) return demoCommerce.demoUpdateOrderStatus(orderId, status) as never;
    return demoCommerce.demoGetOrder(orderId) as never;
  }
  try {
    const updateData: Record<string, unknown> = {};
    if (status !== undefined) updateData.status = status;
    if (financial_status !== undefined) updateData.financial_status = financial_status;
    if (fulfillment_status !== undefined) updateData.fulfillment_status = fulfillment_status;
    if (payment_status !== undefined) updateData.payment_status = payment_status;
    if (payment_id !== undefined) updateData.payment_id = payment_id;

    await db.update(orders).set(updateData ).where(eq(orders.id, orderId));
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    return order;
  } catch (error) {
    throw error;
  }
}

export async function listAllOrders() {
  try {
    const data = await db.select().from(orders).orderBy(desc(orders.created_at));
    return { data: data || [], error: null };
  } catch (error) {
    return { data: [], error };
  }
}

export async function updateOrder(orderId: string, updates: Record<string, string>) {
  const status = updates?.status;
  const financial_status = updates?.financial_status;
  const fulfillment_status = updates?.fulfillment_status;
  const payment_status = updates?.payment_status;
  const payment_id = updates?.payment_id;
  return updateOrderStatus(orderId, status, financial_status, fulfillment_status, payment_status, payment_id);
}

export interface MarkOrderPaidResult {
  transitioned: boolean;
  conflict: boolean;
  order: typeof orders.$inferSelect | null;
}

interface MarkOrderPaidPayload {
  payment_id: string;
  financial_status?: string;
  source?: string;
  operator_id?: string | null;
  store_id?: string | null;
  /**
   * True only after an external provider has already confirmed/captured money.
   * If local finalization fails in that case, persist an explicit conflict
   * instead of pretending the order is normally paid.
   */
  external_payment_confirmed?: boolean;
}

async function recordPaymentFinalizeConflict(
  orderId: string,
  payload: MarkOrderPaidPayload,
  cause: unknown,
): Promise<MarkOrderPaidResult> {
  return db.transaction(async (tx) => {
    const result = await tx.update(orders).set({
      status: "payment_conflict",
      financial_status: payload.financial_status || "paid",
      payment_status: "paid",
      payment_id: payload.payment_id,
      updated_at: new Date(),
    }).where(and(
      eq(orders.id, orderId),
      or(isNull(orders.payment_status), and(ne(orders.payment_status, "paid"), ne(orders.payment_status, "refunded"))),
      or(isNull(orders.financial_status), ne(orders.financial_status, "refunded")),
    ));

    const affectedRows = (result as unknown as [{ affectedRows: number }, unknown])[0]?.affectedRows ?? 0;
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order) return { transitioned: false, conflict: false, order: null };

    if (affectedRows >= 1) {
      if (parseMoneyToCents(String(order.total_amount ?? "0.00")) > 0) {
        await recordOrderPayment({
          orderId: order.id,
          channel: order.source === "pos" ? "pos" : "storefront",
          method: order.payment_method || "unknown",
          label: order.payment_method || "Unknown",
          amount: order.total_amount,
          reference: "payment_finalize_conflict",
          providerTransactionId: payload.payment_id,
          status: "recorded",
          recordedBy: payload.operator_id ?? null,
        }, tx);
      }

      const reason = cause instanceof Error ? cause.message : String(cause);
      await insertOrderTimeline({
        order_id: order.id,
        action: "payment_conflict",
        description: `Payment confirmed but local finalization failed (${payload.source ?? "payment"}): ${reason.slice(0, 500)}`,
        old_value: "unpaid",
        new_value: "payment_conflict",
        operator_id: payload.operator_id ?? null,
      }, tx);
      await recordPaymentConflictEvent(order, tx);
    }

    const [updated] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    return {
      transitioned: affectedRows >= 1,
      conflict: updated?.status === "payment_conflict",
      order: updated ?? null,
    };
  });
}

async function finalizeOrderPaidInTransaction(
  tx: DbTx,
  orderId: string,
  payload: MarkOrderPaidPayload,
): Promise<{ result: MarkOrderPaidResult; confirmationEmailId: string | null }> {
  const update = await tx.update(orders).set({
    status: "paid",
    financial_status: payload.financial_status || "paid",
    payment_status: "paid",
    payment_id: payload.payment_id,
    updated_at: new Date(),
  }).where(and(
    eq(orders.id, orderId),
    or(isNull(orders.payment_status), and(ne(orders.payment_status, "paid"), ne(orders.payment_status, "refunded"))),
    or(isNull(orders.financial_status), ne(orders.financial_status, "refunded")),
    or(isNull(orders.status), and(ne(orders.status, "cancelled"), ne(orders.status, "refunded"))),
  ));

  const affectedRows = (update as unknown as [{ affectedRows: number }, unknown])[0]?.affectedRows ?? 0;
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) {
    return {
      result: { transitioned: false, conflict: false, order: null },
      confirmationEmailId: null,
    };
  }

  if (affectedRows < 1) {
    return {
      result: {
        transitioned: false,
        conflict: order.status === "payment_conflict",
        order,
      },
      confirmationEmailId: null,
    };
  }

  const stock = await deductInventoryForOrderInTransaction(order.id, {
    operatorId: payload.operator_id ?? null,
    storeId: payload.store_id ?? order.store_id ?? null,
    source: payload.source ?? "payment",
  }, tx);

  if (order.coupon_id) {
    await consumeCouponInTransaction(order.coupon_id, tx);
  }

  const totalCents = parseMoneyToCents(String(order.total_amount ?? '0.00'));
  const walletCents = parseMoneyToCents(String(order.wallet_amount ?? '0.00'));
  if (totalCents > 0) {
    await recordOrderPayment({
      orderId: order.id,
      channel: order.source === "pos" ? "pos" : "storefront",
      method: order.payment_method || "unknown",
      label: order.payment_method || "Unknown",
      amount: order.total_amount,
      reference: null,
      providerTransactionId: payload.payment_id,
      status: "recorded",
      recordedBy: payload.operator_id ?? null,
    }, tx);
  }
  if (walletCents > 0) {
    await recordOrderPayment(walletLedgerEntry(order.id, formatCents(walletCents), WALLET_METHOD, payload.operator_id ?? null), tx);
  }

  await accrueCommissionForPaidOrder(order, tx, await getProgramSettings(tx));

  if (stock.deducted) {
    await insertOrderTimeline({
      order_id: order.id,
      action: "stock_deducted",
      description: `Inventory allocated for ${stock.items.length} item(s) (${payload.source ?? "payment"})`,
      operator_id: payload.operator_id ?? null,
    }, tx);
  }

  await insertOrderTimeline({
    order_id: order.id,
    action: "paid",
    description: `支付确认(来源: ${payload.source ?? "payment"})`,
    old_value: "unpaid",
    new_value: "paid",
    operator_id: payload.operator_id ?? null,
  }, tx);

  const [updated] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  // Only the transaction that performed the transition notifies, and it
  // commits or rolls back together with the payment.
  const confirmationEmailId = await recordOrderPaidEvents(updated ?? order, tx);
  return {
    result: { transitioned: true, conflict: false, order: updated ?? order },
    confirmationEmailId,
  };
}

/**
 * Finalize a verified payment as one database transaction.
 *
 * The order row, inventory allocation, coupon consumption, payment ledger and
 * timeline commit together. A local failure rolls the transaction back.
 *
 * For externally captured payments, a rollback is followed by an explicit
 * payment_conflict state so the database never presents the order as a normal
 * paid order without the required local effects.
 */
export async function markOrderPaidIfNotAlready(
  orderId: string,
  payload: MarkOrderPaidPayload,
): Promise<MarkOrderPaidResult> {
  try {
    let confirmationEmailId: string | null = null;
    const result = await db.transaction(async (tx): Promise<MarkOrderPaidResult> => {
      const finalized = await finalizeOrderPaidInTransaction(tx, orderId, payload);
      confirmationEmailId = finalized.confirmationEmailId;
      return finalized.result;
    });
    await afterPosTransactionCommit(() => deliverQueuedEmailSafely(confirmationEmailId));

    if (
      payload.external_payment_confirmed
      && result.order
      && result.order.payment_status !== "paid"
    ) {
      return recordPaymentFinalizeConflict(
        orderId,
        payload,
        new Error(`cannot finalize order from status ${result.order.status}`),
      );
    }
    return result;
  } catch (error) {
    if (!payload.external_payment_confirmed) throw error;
    return recordPaymentFinalizeConflict(orderId, payload, error);
  }
}
