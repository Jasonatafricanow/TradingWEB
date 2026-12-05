import { consumeApprovalToken } from "./pos-approval-service";
import { posTransaction } from "./pos-idempotency-service";
import { db } from '@/lib/db';
import { asc, eq } from 'drizzle-orm';
import { orders, orderItems, orderTimeline, paymentMethods, stores } from '@/storage/database/shared/schema';
import { randomUUID } from 'node:crypto';
import { recordOrderPayment } from '@/services/orders/order-payment-service';
import { priceOrder, type DbTx, type PriceOrderInput, type PricedOrder } from '@/services/orders/order-pricing-service';
import { validateFulfillment } from '@/services/orders/fulfillment-validation-service';
import { allocateInventory } from '@/services/inventory/inventory-allocation-service';
import { formatCents, parseMoneyToCents } from '@/services/orders/order-money';
import { hashPosRequest, OFFLINE_REPLAY_MAX_CLOCK_SKEW_MS, stripCheckoutDeliveryMetadata, type PosCheckoutRequestV1, type PosOrderDto } from './pos-contracts';
import { PosApiError } from './pos-errors';
import { parseUnapprovedDiscountBps, parsePosTaxRateBps, parseStoreMetadata } from './pos-store-config';
import { runIdempotent, type IdempotencyCompletion, type IdempotencyInput } from './pos-idempotency-service';
import type { PosOperatorContext } from './pos-operator-session-service';
import { enqueuePosAuditEvent, type EnqueuePosAuditEvent } from './pos-audit-outbox-service';
import { findOpenShiftId } from './pos-shift-service';
import { upsertOpenAdminTask } from './task-service';
import { TIMELINE_MESSAGES } from '@/lib/api-messages';

// P3 POS:门店收银。
// POS 结账必须强一致:库存不足直接失败、不创建已付款订单、
// 不吞异常 —— 校验、扣门店库存、orders/order_items/inventory_transactions/
// order_timeline 全部在同一个数据库事务里,任何一步失败整体回滚。
// 例外:origin=offline_replay 的离线补传单是"已经发生的销售",库存不足时照常入账、
// 库存记为负数,并为差额开一条 inventory_shortfall 待办(见 docs/adr/ADR-0001)。
//
// 库存口径(catalog 与 checkout 严格一致):
// - 无变体商品:只使用 variant_id IS NULL 的 inventory 行;本门店行优先,
//   其次未归属门店(store_id IS NULL)的仓库行,多行摊扣;其他门店的行不可用。
// - 变体商品同样只使用 inventory 行账。0031 会安全迁移可唯一定位的旧汇总库存；
//   无法唯一定位的旧数据写入迁移异常清单，目录与结账均不会猜测其门店归属。

export class PosCheckoutError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

// ── P3-02 商品搜索 ──────────────────────────────────────────────

export interface PosCatalogItem {
  product_id: string;
  variant_id: string | null;
  title: string;
  variant_title: string | null;
  sku: string | null;
  barcode: string | null;
  price: number;
  type: string;
  stock: number;
  image: string | null;
}

export async function searchPosCatalog(query: string, storeId?: string, limit = 20): Promise<PosCatalogItem[]> {
  const q = `%${query.trim()}%`;
  const exact = query.trim();
  // 未选门店时只看未归属门店的仓库行
  const storeCond = storeId ? '(i.store_id = ? OR i.store_id IS NULL)' : 'i.store_id IS NULL';

  // 无变体商品:只统计 variant_id IS NULL 的库存行(与 checkout 同口径)
  const [productRows] = await db.$client.execute(
    `SELECT p.id as product_id, NULL as variant_id, p.title, NULL as variant_title, p.barcode as sku, p.barcode as barcode,
       p.price, p.type, p.image_key as image,
       (SELECT COALESCE(SUM(i.stock),0) FROM inventory i
         WHERE i.product_id = p.id AND i.variant_id IS NULL AND ${storeCond}) as stock
     FROM products p
     WHERE p.status = 'active'
       AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id)
       AND (p.barcode = ? OR p.barcode LIKE ? OR p.title LIKE ? OR p.title_en LIKE ?)
     LIMIT ?`,
    // LIMIT 参数必须以字符串绑定:mysql2 把 JS number 编码为 DOUBLE,部分 MySQL 版本拒收
    storeId ? [storeId, exact, q, q, q, String(limit)] : [exact, q, q, q, String(limit)]
  );

  // 变体:按商品名、产品条码或 SKU 搜,精确命中排最前(扫码/输码场景)。
  // 库存只取本门店与未归属的 inventory 行，不含其他门店，也不回退旧汇总字段。
  const [variantRows] = await db.$client.execute(
    `SELECT p.id as product_id, v.id as variant_id, p.title, v.title as variant_title, COALESCE(v.sku, v.barcode, p.barcode) as sku, COALESCE(v.barcode, p.barcode) as barcode,
       v.price, p.type, COALESCE(v.image, p.image_key) as image,
       (SELECT COALESCE(SUM(i.stock),0) FROM inventory i
         WHERE i.product_id = p.id AND i.variant_id = v.id AND ${storeCond}) as stock
     FROM product_variants v
     JOIN products p ON v.product_id = p.id
     WHERE p.status = 'active'
       AND (v.sku = ? OR v.barcode = ? OR p.barcode = ? OR v.sku LIKE ? OR v.barcode LIKE ? OR p.barcode LIKE ? OR p.title LIKE ? OR p.title_en LIKE ?)
     ORDER BY (v.sku = ? OR v.barcode = ? OR p.barcode = ?) DESC, p.title ASC
     LIMIT ?`,
    storeId
      ? [storeId, exact, exact, exact, q, q, q, q, q, exact, exact, exact, String(limit)]
      : [exact, exact, exact, q, q, q, q, q, exact, exact, exact, String(limit)]
  );

  const normalize = (r: Record<string, unknown>): PosCatalogItem => ({
    product_id: String(r.product_id),
    variant_id: r.variant_id ? String(r.variant_id) : null,
    title: String(r.title ?? ''),
    variant_title: r.variant_title ? String(r.variant_title) : null,
    sku: r.sku ? String(r.sku) : null,
    barcode: r.barcode ? String(r.barcode) : null,
    price: Number(r.price || 0),
    type: String(r.type ?? ''),
    stock: Number(r.stock || 0),
    image: r.image ? String(r.image) : null,
  });

  const variants = (variantRows as Record<string, unknown>[]).map(normalize);
  const plain = (productRows as Record<string, unknown>[]).map(normalize);
  return [...variants, ...plain].slice(0, limit);
}

// ── P3-03 强一致结账 ────────────────────────────────────────────

// ── P3-04 门店日结 ──────────────────────────────────────────────

export interface PosDailyReport {
  store: { id: string; name: string; timezone_offset?: string } | null;
  date: string;
  order_count: number;
  gross_amount?: number;
  refunded_amount?: number;
  total_amount: number;
  by_payment_method: { method: string; count: number; amount: number }[];
  orders: {
    order_no: string;
    created_at: string;
    total_amount: number;
    discount_amount: number;
    payment_method: string | null;
    buyer_phone: string | null;
  }[];
}

/** JS Date → drizzle 写库用的 UTC 'YYYY-MM-DD HH:mm:ss' 表示 */
function toUtcSqlString(d: Date): string {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function parseTimezoneOffsetMinutes(value: string): number {
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(value);
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === '-' ? -minutes : minutes;
}

function localDayUtcWindow(date: string, timezoneOffset: string): { startUtc: string; endUtc: string } {
  const [year, month, day] = date.split('-').map(Number);
  const offsetMin = parseTimezoneOffsetMinutes(timezoneOffset);
  const dayStart = new Date(Date.UTC(year, month - 1, day) - offsetMin * 60_000);
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);
  return { startUtc: toUtcSqlString(dayStart), endUtc: toUtcSqlString(dayEnd) };
}

/**
 * 按门店按日汇总 POS 销售(已取消订单不计入, 扣除当日已完成退款且不重复计入换货抵扣),
 * 遵循门店 metadata.timezone_offset 日界并按 order_payments(status='recorded') 拆分收款方式。
 */
export async function getPosDailyReport(storeId: string, date: string): Promise<PosDailyReport> {
  const [storeRows] = await db.$client.execute('SELECT id, name, metadata FROM stores WHERE id = ? LIMIT 1', [storeId]);
  const rawStore = (storeRows as Array<{ id: string; name: string; metadata?: unknown }>)[0] ?? null;
  const storeMeta = parseStoreMetadata(rawStore?.metadata);
  const timezoneOffset = typeof storeMeta.timezone_offset === 'string' && /^[+-]\d{2}:\d{2}$/.test(storeMeta.timezone_offset)
    ? storeMeta.timezone_offset
    : '+00:00';
  const store = rawStore ? { id: rawStore.id, name: rawStore.name, timezone_offset: timezoneOffset } : null;

  const { startUtc, endUtc } = localDayUtcWindow(date, timezoneOffset);

  const where = `WHERE o.source = 'pos' AND o.store_id = ? AND o.created_at >= ? AND o.created_at < ? AND o.status != 'cancelled'`;
  const whereParams = [storeId, startUtc, endUtc];

  const [
    [summaryRows],
    [refundSummaryRows],
    [paymentRows],
    [legacyPaymentRows],
    [refundTenderRows],
    [legacyRefundRows],
    [orderRows],
  ] = await Promise.all([
    db.$client.execute(
      `SELECT COUNT(*) as order_count, COALESCE(SUM(o.total_amount), 0) as gross_amount FROM orders o ${where}`,
      whereParams,
    ),
    db.$client.execute(
      `SELECT COALESCE(SUM(r.amount), 0) as refunded_amount
       FROM refunds r
       INNER JOIN orders o ON o.id = r.order_id
       WHERE o.source = 'pos' AND o.store_id = ? AND o.status != 'cancelled'
         AND r.status = 'completed' AND r.created_at >= ? AND r.created_at < ?`,
      whereParams,
    ),
    db.$client.execute(
      `SELECT p.method as method, COUNT(DISTINCT p.order_id) as count, COALESCE(SUM(p.amount), 0) as amount
       FROM order_payments p
       INNER JOIN orders o ON o.id = p.order_id
       ${where} AND p.status = 'recorded' AND p.method != 'exchange_credit'
       GROUP BY p.method`,
      whereParams,
    ),
    db.$client.execute(
      `SELECT COALESCE(o.payment_method, 'unknown') as method, COUNT(*) as count, COALESCE(SUM(o.total_amount), 0) as amount
       FROM orders o
       ${where}
         AND NOT EXISTS (SELECT 1 FROM order_payments p WHERE p.order_id = o.id AND p.status = 'recorded')
       GROUP BY COALESCE(o.payment_method, 'unknown')`,
      whereParams,
    ),
    db.$client.execute(
      `SELECT t.method as method, COALESCE(SUM(t.amount), 0) as amount
       FROM pos_refund_tenders t
       INNER JOIN refunds r ON r.id = t.refund_id
       INNER JOIN orders o ON o.id = r.order_id
       WHERE o.source = 'pos' AND o.store_id = ? AND o.status != 'cancelled'
         AND r.status = 'completed' AND r.created_at >= ? AND r.created_at < ?
       GROUP BY t.method`,
      whereParams,
    ),
    db.$client.execute(
      `SELECT COALESCE(o.payment_method, 'unknown') as method, COALESCE(SUM(r.amount), 0) as amount
       FROM refunds r
       INNER JOIN orders o ON o.id = r.order_id
       WHERE o.source = 'pos' AND o.store_id = ? AND o.status != 'cancelled'
         AND r.status = 'completed' AND r.created_at >= ? AND r.created_at < ?
         AND NOT EXISTS (SELECT 1 FROM pos_refund_tenders t WHERE t.refund_id = r.id)
         AND NOT EXISTS (SELECT 1 FROM pos_exchanges ex WHERE ex.refund_id = r.id)
       GROUP BY COALESCE(o.payment_method, 'unknown')`,
      whereParams,
    ),
    db.$client.execute(
      `SELECT o.order_no, o.created_at, o.total_amount, o.discount_amount, o.payment_method, o.buyer_phone
       FROM orders o ${where} ORDER BY o.created_at ASC LIMIT ?`,
      [...whereParams, String(500)],
    ),
  ]);

  const summary = (summaryRows as Record<string, unknown>[])[0] || {};
  const refundSummary = (refundSummaryRows as Record<string, unknown>[])[0] || {};
  const grossCents = Math.round(Number(summary.gross_amount || 0) * 100);
  const refundedCents = Math.round(Number(refundSummary.refunded_amount || 0) * 100);
  const netCents = grossCents - refundedCents;

  const methodTotals = new Map<string, { method: string; count: number; cents: number }>();
  const addMethod = (method: string, count: number, cents: number) => {
    const existing = methodTotals.get(method) ?? { method, count: 0, cents: 0 };
    existing.count += count;
    existing.cents += cents;
    methodTotals.set(method, existing);
  };

  for (const r of (paymentRows as Record<string, unknown>[])) {
    addMethod(String(r.method ?? 'unknown'), Number(r.count || 0), Math.round(Number(r.amount || 0) * 100));
  }
  for (const r of (legacyPaymentRows as Record<string, unknown>[])) {
    addMethod(String(r.method ?? 'unknown'), Number(r.count || 0), Math.round(Number(r.amount || 0) * 100));
  }
  for (const r of (refundTenderRows as Record<string, unknown>[])) {
    addMethod(String(r.method ?? 'unknown'), 0, -Math.round(Number(r.amount || 0) * 100));
  }
  for (const r of (legacyRefundRows as Record<string, unknown>[])) {
    addMethod(String(r.method ?? 'unknown'), 0, -Math.round(Number(r.amount || 0) * 100));
  }

  const byPaymentMethod = [...methodTotals.values()]
    .map((entry) => ({
      method: entry.method,
      count: entry.count,
      amount: entry.cents / 100,
    }))
    .sort((a, b) => b.amount - a.amount);

  return {
    store,
    date,
    order_count: Number(summary.order_count || 0),
    gross_amount: grossCents / 100,
    refunded_amount: refundedCents / 100,
    total_amount: netCents / 100,
    by_payment_method: byPaymentMethod,
    orders: (orderRows as Record<string, unknown>[]).map((r) => ({
      order_no: String(r.order_no ?? ''),
      created_at: String(r.created_at ?? ''),
      total_amount: Number(r.total_amount || 0),
      discount_amount: Number(r.discount_amount || 0),
      payment_method: r.payment_method ? String(r.payment_method) : null,
      buyer_phone: r.buyer_phone ? String(r.buyer_phone) : null,
    })),
  };
}

export interface PosCheckoutInputV1 extends PosCheckoutRequestV1 {
  account_user_id: string;
  operator: PosOperatorContext;
}

export interface PosCheckoutStore {
  id: string;
  name: string;
  status: string;
  currency: string;
  taxRateBps: number;
  maxUnapprovedDiscountBps?: number;
  pricingVersion: string;
  paymentMethods: string[];
}

interface PosOrderInsert extends Record<string, unknown> {
  id: string;
  order_no: string;
  total_amount: string;
  staff_id: string;
  account_user_id: string;
}

interface PosOrderItemInsert extends Record<string, unknown> {
  id: string;
  order_id: string;
}

export interface PosInventoryShortfall {
  orderId: string;
  orderNo: string;
  storeId: string;
  staffId: string;
  occurredAt: string;
  productId: string;
  variantId: string | null;
  sku: string | null;
  title: string;
  quantity: number;
  shortfall: number;
  /** in_store: goods already handed over. pickup/ship: still owed to the customer. */
  fulfillmentMethod: string;
  /** Device time was ahead of the server by more than the allowed skew; occurredAt was clamped. */
  clockSkew: boolean;
}

export interface PosCheckoutDependencies {
  consumeApprovalToken: typeof consumeApprovalToken;
  getStore(storeId: string): Promise<PosCheckoutStore | null>;
  validateFulfillment: typeof validateFulfillment;
  priceOrder(input: PriceOrderInput, tx: DbTx): Promise<PricedOrder>;
  runIdempotent<T>(input: IdempotencyInput, work: () => Promise<T>, completion?: IdempotencyCompletion<T>): Promise<T>;
  transaction<T>(work: (tx: DbTx) => Promise<T>): Promise<T>;
  findOpenShiftId(storeId: string, tx: DbTx): Promise<string | null>;
  insertOrder(input: PosOrderInsert, tx: DbTx): Promise<void>;
  insertOrderItem(input: PosOrderItemInsert, tx: DbTx): Promise<void>;
  allocateInventory(input: Parameters<typeof allocateInventory>[0], tx: DbTx): ReturnType<typeof allocateInventory>;
  recordOrderPayment(input: Parameters<typeof recordOrderPayment>[0], tx: DbTx): ReturnType<typeof recordOrderPayment>;
  insertTimeline(input: Record<string, unknown>, tx: DbTx): Promise<void>;
  /** Opens a reconciliation task for units an offline sale took beyond available stock. */
  recordInventoryShortfall(input: PosInventoryShortfall, tx: DbTx): Promise<void>;
  enqueueAuditEvent: EnqueuePosAuditEvent;
  newId(): string;
  newOrderNo(): string;
  now(): Date;
}

function generatePosOrderNo(): string {
  const now = new Date();
  const dateStr = now.getFullYear().toString() +
    String(now.getMonth() + 1).padStart(2, '0') +
    String(now.getDate()).padStart(2, '0');
  const random = Math.random().toString(36).substring(2, 8).toUpperCase();
  return 'POS' + dateStr + random;
}

function metadataObject(value: unknown): Record<string, unknown> {
  return parseStoreMetadata(value);
}

const databaseCheckoutDependencies: PosCheckoutDependencies = {
  consumeApprovalToken,
  async getStore(storeId) {
    const [store] = await db.select({
      id: stores.id,
      name: stores.name,
      status: stores.status,
      metadata: stores.metadata,
    }).from(stores).where(eq(stores.id, storeId)).limit(1);
    if (!store) return null;
    const methods = await db.select({ code: paymentMethods.code })
      .from(paymentMethods)
      .where(eq(paymentMethods.enabled, true))
      .orderBy(asc(paymentMethods.sort_order));
    const metadata = metadataObject(store.metadata);
    return {
      id: store.id,
      name: store.name,
      status: store.status,
      currency: typeof metadata.currency === 'string' ? metadata.currency : 'USD',
      taxRateBps: parsePosTaxRateBps(metadata.tax_rate),
      maxUnapprovedDiscountBps: parseUnapprovedDiscountBps(metadata.max_unapproved_discount_bps),
      pricingVersion: typeof metadata.pricing_version === 'string' ? metadata.pricing_version : 'pos-v1',
      paymentMethods: methods.map((method) => method.code),
    };
  },
  validateFulfillment,
  priceOrder: (input, tx) => priceOrder(input, undefined, tx),
  runIdempotent,
  transaction: (work) => posTransaction(work),
  findOpenShiftId,
  async insertOrder(input, tx) {
    await tx.insert(orders).values(input as typeof orders.$inferInsert);
  },
  async insertOrderItem(input, tx) {
    await tx.insert(orderItems).values(input as typeof orderItems.$inferInsert);
  },
  allocateInventory: (input, tx) => allocateInventory(input, undefined, tx),
  recordOrderPayment,
  async insertTimeline(input, tx) {
    await tx.insert(orderTimeline).values(input as typeof orderTimeline.$inferInsert);
  },
  async recordInventoryShortfall(input, tx) {
    await upsertOpenAdminTask(tx, {
      task_type: 'inventory_shortfall',
      source_type: 'order',
      source_id: input.orderId,
      dedupe_suffix: `${input.productId}:${input.variantId ?? ''}`,
      store_id: input.storeId,
      priority: 'high',
      title: TIMELINE_MESSAGES.inventoryShortfallTaskTitle(input.orderNo, input.sku ?? input.title, input.shortfall),
      details: {
        order_id: input.orderId,
        order_no: input.orderNo,
        product_id: input.productId,
        variant_id: input.variantId,
        sku: input.sku,
        title: input.title,
        sold_qty: input.quantity,
        shortfall_qty: input.shortfall,
        fulfillment_method: input.fulfillmentMethod,
        goods_handed_over: input.fulfillmentMethod === 'in_store',
        occurred_at: input.occurredAt,
        device_clock_ahead: input.clockSkew,
        staff_id: input.staffId,
        link: `/admin/orders/${input.orderId}`,
      },
    });
  },
  enqueueAuditEvent: enqueuePosAuditEvent,
  newId: randomUUID,
  newOrderNo: generatePosOrderNo,
  now: () => new Date(),
};

function combinedDiscount(priced: PricedOrder): string {
  return formatCents(parseMoneyToCents(priced.lineDiscountTotal) + parseMoneyToCents(priced.orderDiscount));
}

function authoritativePreview(priced: PricedOrder) {
  return {
    subtotal: priced.subtotal,
    discount: combinedDiscount(priced),
    tax: priced.tax,
    total: priced.total,
  };
}

function assertOperator(input: PosCheckoutInputV1): void {
  if (
    input.account_user_id !== input.operator.accountUserId
    || input.staff_id !== input.operator.staffId
    || input.store_id !== input.operator.storeId
  ) {
    throw new PosApiError('OPERATOR_MISMATCH', 'Operator session does not match checkout request', 403);
  }
  if (!input.operator.permissions.includes('checkout')) {
    throw new PosApiError('CHECKOUT_PERMISSION_REQUIRED', 'Operator does not have checkout permission', 403);
  }
}

export async function posCheckout(
  input: PosCheckoutInputV1,
  dependencies: PosCheckoutDependencies = databaseCheckoutDependencies,
): Promise<PosOrderDto> {
  assertOperator(input);
  const store = await dependencies.getStore(input.store_id);
  if (!store) throw new PosApiError('STORE_NOT_FOUND', 'Store not found', 404);
  if (store.status !== 'active') throw new PosApiError('STORE_INACTIVE', 'Store is not active', 409);
  if (input.currency !== store.currency) {
    throw new PosApiError('CURRENCY_MISMATCH', 'Checkout currency does not match store currency', 409, false, { currency: store.currency });
  }
  if (input.pricing_version !== store.pricingVersion) {
    throw new PosApiError('PRICING_VERSION_CHANGED', 'Pricing version changed', 409, false, { pricing_version: store.pricingVersion });
  }
  for (const payment of input.payments) {
    if (!store.paymentMethods.includes(payment.method) && !payment.method.startsWith('custom_')) {
      throw new PosApiError('PAYMENT_METHOD_NOT_ALLOWED', `Payment method is not allowed: ${payment.method}`, 400);
    }
  }
  const offlineReplay = input.origin === 'offline_replay';
  // occurred_at is metadata from the device clock. A fast clock must not turn a real sale into a
  // rejection, so it is clamped to server time and the skew is flagged instead.
  let occurredAt: string | null = null;
  let clockSkew = false;
  if (offlineReplay) {
    const reported = Date.parse(input.occurred_at ?? '');
    const serverNow = dependencies.now().getTime();
    clockSkew = !Number.isFinite(reported) || reported > serverNow + OFFLINE_REPLAY_MAX_CLOCK_SKEW_MS;
    occurredAt = new Date(Number.isFinite(reported) ? Math.min(reported, serverNow) : serverNow).toISOString();
  }
  const fulfillment = dependencies.validateFulfillment(input.fulfillment);
  const { account_user_id: _accountUserId, operator: _operator, approval_token: approvalToken, ...withDelivery } = input;
  void _accountUserId;
  void _operator;
  // origin/occurred_at describe how the request arrived, not the sale, so they stay out of every
  // hash: a timed-out first attempt and its offline replay are the same sale under the same key.
  const request = stripCheckoutDeliveryMetadata(withDelivery);

  return dependencies.runIdempotent({
    key: input.idempotency_key,
    operation: 'checkout',
    storeId: input.store_id,
    requestHash: hashPosRequest(request),
  }, () => dependencies.transaction(async (tx) => {
    const priced = await dependencies.priceOrder({
      items: input.items,
      order_discount: input.order_discount,
      tax_rate_bps: store.taxRateBps,
    }, tx);
    const maximum = store.maxUnapprovedDiscountBps ?? 0;
    const exceeds = priced.lines.some(line => parseMoneyToCents(line.lineDiscount) * 10000 > parseMoneyToCents(line.unitPrice) * line.quantity * maximum)
      || parseMoneyToCents(combinedDiscount(priced)) * 10000 > parseMoneyToCents(priced.subtotal) * maximum;
    if (exceeds) {
      if (!approvalToken) throw new PosApiError('DISCOUNT_APPROVAL_REQUIRED', 'Discount requires independent approval', 403, false, { resource_hash: hashPosRequest(request), operation: 'checkout_discount' });
      const approvedBy = await dependencies.consumeApprovalToken(approvalToken, 'checkout_discount', hashPosRequest(request), input.store_id, tx);
      if (approvedBy === input.operator.staffId) throw new PosApiError('INDEPENDENT_APPROVER_REQUIRED', 'Discount must be approved by another staff member', 403);
    }
    const preview = authoritativePreview(priced);
    if (JSON.stringify(preview) !== JSON.stringify(input.pricing_preview)) {
      throw new PosApiError('PRICING_CHANGED', 'Authoritative pricing changed', 409, false, preview);
    }
    const paymentTotal = input.payments.reduce((sum, payment) => sum + parseMoneyToCents(payment.amount), 0);
    if (paymentTotal !== parseMoneyToCents(priced.total)) {
      throw new PosApiError('PAYMENT_TOTAL_MISMATCH', 'Payments must equal the authoritative total', 409, false, { total: priced.total });
    }

    const orderId = dependencies.newId();
    const orderNo = dependencies.newOrderNo();
    const now = dependencies.now();
    const fulfillmentStatus = fulfillment.method === 'in_store' ? 'fulfilled' : 'unfulfilled';
    const pickupAt = fulfillment.method === 'pickup' ? fulfillment.pickup_at ?? null : null;
    const shiftId = await dependencies.findOpenShiftId(store.id, tx);
    await dependencies.insertOrder({
      id: orderId,
      order_no: orderNo,
      user_id: input.customer_id ?? 'pos-guest',
      store_id: store.id,
      shift_id: shiftId,
      source: 'pos',
      client_ref: input.idempotency_key,
      status: 'completed',
      financial_status: 'paid',
      payment_status: 'paid',
      fulfillment_status: fulfillmentStatus,
      total_amount: priced.total,
      currency: store.currency,
      payment_method: input.payments.length === 1 ? input.payments[0].method : 'split',
      payment_id: `pos:${input.staff_id}`,
      buyer_name: 'contact_name' in fulfillment ? fulfillment.contact_name ?? null : null,
      buyer_phone: 'phone' in fulfillment ? fulfillment.phone ?? null : null,
      pickup_contact_name: fulfillment.method === 'pickup' ? fulfillment.contact_name : null,
      pickup_phone: fulfillment.method === 'pickup' ? fulfillment.phone : null,
      pickup_store_id: fulfillment.method === 'pickup' ? store.id : null,
      delivery_date: pickupAt?.slice(0, 10) ?? null,
      delivery_time_slot: pickupAt?.slice(11, 16) ?? null,
      shipping_address: fulfillment.method === 'ship' ? { address: fulfillment.address } : null,
      notes: input.note,
      discount_amount: preview.discount,
      created_at: now,
      staff_id: input.staff_id,
      account_user_id: input.account_user_id,
    }, tx);

    const dtoItems: PosOrderDto['items'] = [];
    for (const line of priced.lines) {
      const itemId = dependencies.newId();
      await dependencies.insertOrderItem({
        id: itemId,
        order_id: orderId,
        product_id: line.productId,
        variant_id: line.variantId,
        product_title: line.title,
        product_type: line.productType,
        sku: line.sku,
        quantity: line.quantity,
        unit_price: line.unitPrice,
        subtotal: line.lineTotal,
        delivery_method: fulfillment.method,
      }, tx);
      dtoItems.push({
        id: itemId,
        product_id: line.productId,
        variant_id: line.variantId,
        name: line.title,
        sku: line.sku,
        quantity: line.quantity,
        unit_price: line.unitPrice,
        line_discount: line.lineDiscount,
        delivery_method: fulfillment.method,
      });
    }

    for (const payment of input.payments) {
      await dependencies.recordOrderPayment({
        orderId,
        channel: 'pos',
        method: payment.method,
        label: payment.label,
        amount: payment.amount,
        reference: payment.reference,
        providerTransactionId: null,
        status: 'recorded',
        recordedBy: input.staff_id,
      }, tx);
    }
    // Counter sales fail closed on stock (INSUFFICIENT_INVENTORY rolls everything back). An offline
    // replay reports a sale that already happened: rejecting it would only erase the order and its
    // payments from the books, so it is recorded and the shortfall becomes a task for a manager.
    const allocations = await dependencies.allocateInventory({
      storeId: store.id,
      lines: priced.lines,
      operatorId: input.staff_id,
      referenceType: 'order',
      referenceId: orderId,
      note: offlineReplay ? `POS offline sale (${store.name})` : `POS sale (${store.name})`,
      allowShortfall: offlineReplay,
    }, tx);
    // One task per product/variant even if the order has several lines of it.
    const byItem = new Map<string, { productId: string; variantId: string | null; quantity: number; shortfall: number }>();
    for (const allocation of allocations ?? []) {
      const key = `${allocation.productId}\u0000${allocation.variantId ?? ''}`;
      const entry = byItem.get(key) ?? { productId: allocation.productId, variantId: allocation.variantId, quantity: 0, shortfall: 0 };
      entry.quantity += allocation.quantity;
      entry.shortfall += allocation.shortfall;
      byItem.set(key, entry);
    }
    const shortfalls = [...byItem.values()].filter((item) => item.shortfall > 0);
    for (const item of shortfalls) {
      const line = priced.lines.find((candidate) => candidate.productId === item.productId && candidate.variantId === item.variantId);
      // Deliberately inside the sale transaction: a recorded oversell without its task would be invisible.
      await dependencies.recordInventoryShortfall({
        orderId,
        orderNo,
        storeId: store.id,
        staffId: input.staff_id,
        occurredAt: occurredAt ?? now.toISOString(),
        productId: item.productId,
        variantId: item.variantId,
        sku: line?.sku ?? null,
        title: line?.title ?? item.productId,
        quantity: item.quantity,
        shortfall: item.shortfall,
        fulfillmentMethod: fulfillment.method,
        clockSkew,
      }, tx);
    }
    await dependencies.insertTimeline({
      id: dependencies.newId(),
      order_id: orderId,
      action: 'pos_sale',
      description: offlineReplay
        ? `POS offline sale @ ${store.name}, occurred ${occurredAt}${clockSkew ? ' (device clock ahead)' : ''}`
        : `POS sale @ ${store.name}`,
      new_value: priced.total,
      operator_id: input.staff_id,
      created_at: now,
    }, tx);
    await dependencies.enqueueAuditEvent(tx, {
      eventType: 'pos.checkout.completed',
      entityType: 'order',
      entityId: orderId,
      storeId: store.id,
      operatorId: input.staff_id,
      payload: {
        order_no: orderNo,
        total: priced.total,
        shift_id: shiftId,
        ...(offlineReplay ? {
          origin: 'offline_replay',
          occurred_at: occurredAt,
          reported_occurred_at: input.occurred_at,
          device_clock_ahead: clockSkew,
          shortfalls: shortfalls.map((item) => ({
            product_id: item.productId,
            variant_id: item.variantId,
            shortfall: item.shortfall,
          })),
        } : {}),
      },
    });

    return {
      id: orderId,
      order_no: orderNo,
      created_at: now.toISOString(),
      source: 'pos',
      status: 'completed',
      financial_status: 'paid',
      fulfillment_status: fulfillmentStatus,
      subtotal: priced.subtotal,
      discount_total: preview.discount,
      tax_total: priced.tax,
      total: priced.total,
      refunded_total: '0.00',
      pickup_contact_name: fulfillment.method === 'pickup' ? fulfillment.contact_name : null,
      pickup_phone: fulfillment.method === 'pickup' ? fulfillment.phone : null,
      pickup_store_id: fulfillment.method === 'pickup' ? store.id : null,
      pickup_ready_at: null,
      picked_up_at: null,
      items: dtoItems,
      payments: input.payments,
    } satisfies PosOrderDto;
  }), {
    responseStatus: 201,
    resourceType: 'order',
    resourceId: (result) => result.id,
  });
}
