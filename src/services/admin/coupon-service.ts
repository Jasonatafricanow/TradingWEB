import { db } from '@/lib/db';
import { and, desc, eq, like, or, sql } from 'drizzle-orm';
import { coupons } from '@/storage/database/shared/schema';
import { randomUUID, randomBytes } from 'node:crypto';
import type { DbTx } from '@/services/orders/order-pricing-service';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import {
  buildUsdConversionSql,
  convertToUsd,
  netOrderRevenueExpr,
  normalizeOrderCurrency,
  paidOrderCondition,
} from '@/services/orders/paid-criteria';
import { getEffectiveExchangeRates } from '@/services/exchange-rate-service';
import { computeCustomerTier } from '@/services/admin/customer-service';

export const MAX_BATCH_COUPON_COUNT = 500;

export interface Coupon {
  id: string
  code: string
  type: "percentage" | "fixed"
  value: string
  min_order_amount: string
  max_discount?: string
  usage_limit: number
  used_count: number
  starts_at?: string
  expires_at?: string
  is_active: boolean
  campaign_source?: string
  campaign_name?: string
  customer_segment?: string
  description?: string
  created_at: string
}

export interface CouponInput {
  code: string
  type: "percentage" | "fixed"
  value: string | number
  min_order_amount?: string | number
  max_discount?: string | number | null
  usage_limit?: number
  starts_at?: string | Date | null
  expires_at?: string | Date | null
  campaign_source?: string | null
  campaign_name?: string | null
  customer_segment?: string | null
  description?: string | null
  is_active?: boolean
}

export interface BatchCouponInput {
  prefix: string
  count: number
  type: "percentage" | "fixed"
  value: string | number
  min_order_amount?: string | number
  max_discount?: string | number | null
  usage_limit?: number
  starts_at?: string | Date | null
  expires_at?: string | Date | null
  campaign_source?: string | null
  campaign_name?: string | null
  customer_segment?: string | null
  description?: string | null
}

export interface CouponValidation {
  valid: boolean
  coupon?: Coupon
  discount?: number
  message?: string
}

export interface CouponValidationOptions {
  userId?: string
  customerSegment?: string
  now?: Date
}

function parseNonNegativeAmount(value: unknown, fallback = 0): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return fallback;
  return amount;
}

function parseOptionalDate(value: unknown, fieldName: string): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new ValidationError(`${fieldName} 日期格式无效`);
  }
  return date;
}

function normalizeOptionalString(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function validateCouponFields(
  input: Partial<CouponInput>,
  options: { requireCore: boolean; existingType?: 'percentage' | 'fixed' },
): {
  type?: 'percentage' | 'fixed';
  value?: string;
  min_order_amount?: string;
  max_discount?: string | null;
  usage_limit?: number;
  starts_at?: Date | null;
  expires_at?: Date | null;
} {
  const result: {
    type?: 'percentage' | 'fixed';
    value?: string;
    min_order_amount?: string;
    max_discount?: string | null;
    usage_limit?: number;
    starts_at?: Date | null;
    expires_at?: Date | null;
  } = {};

  if (options.requireCore || input.type !== undefined) {
    if (input.type !== 'percentage' && input.type !== 'fixed') {
      throw new ValidationError('优惠券类型必须是 percentage 或 fixed');
    }
    result.type = input.type;
  }

  const effectiveType = result.type ?? options.existingType;

  if (options.requireCore || input.value !== undefined) {
    const val = Number(input.value);
    if (!Number.isFinite(val) || val <= 0) {
      throw new ValidationError('折扣值必须大于 0');
    }
    if (effectiveType === 'percentage' && val > 100) {
      throw new ValidationError('百分比折扣不能超过 100');
    }
    result.value = val.toFixed(2);
  }

  if (input.min_order_amount !== undefined && input.min_order_amount !== null && input.min_order_amount !== '') {
    const min = Number(input.min_order_amount);
    if (!Number.isFinite(min) || min < 0) {
      throw new ValidationError('最低订单金额不能为负数');
    }
    result.min_order_amount = min.toFixed(2);
  } else if (options.requireCore) {
    result.min_order_amount = '0.00';
  }

  if (input.max_discount !== undefined) {
    if (input.max_discount === null || input.max_discount === '') {
      result.max_discount = null;
    } else {
      const max = Number(input.max_discount);
      if (!Number.isFinite(max) || max < 0) {
        throw new ValidationError('最大折扣不能为负数');
      }
      result.max_discount = max.toFixed(2);
    }
  }

  if (input.usage_limit !== undefined && input.usage_limit !== null) {
    const lim = Number(input.usage_limit);
    if (!Number.isFinite(lim) || !Number.isInteger(lim) || lim < 0) {
      throw new ValidationError('使用上限必须是非负整数');
    }
    result.usage_limit = lim;
  } else if (options.requireCore) {
    result.usage_limit = 0;
  }

  const startsAt = parseOptionalDate(input.starts_at, 'starts_at');
  const expiresAt = parseOptionalDate(input.expires_at, 'expires_at');
  if (startsAt !== undefined) result.starts_at = startsAt;
  if (expiresAt !== undefined) result.expires_at = expiresAt;

  if (startsAt && expiresAt && expiresAt <= startsAt) {
    throw new ValidationError('过期时间必须晚于开始时间');
  }

  return result;
}

function toCoupon(row: typeof coupons.$inferSelect): Coupon {
  return {
    id: row.id,
    code: row.code,
    type: row.type === 'fixed' ? 'fixed' : 'percentage',
    value: row.value,
    min_order_amount: row.min_order_amount || '0',
    max_discount: row.max_discount || undefined,
    usage_limit: row.usage_limit || 0,
    used_count: row.used_count || 0,
    starts_at: row.starts_at ? row.starts_at.toISOString() : undefined,
    expires_at: row.expires_at ? row.expires_at.toISOString() : undefined,
    is_active: row.is_active,
    campaign_source: row.campaign_source || undefined,
    campaign_name: row.campaign_name || undefined,
    customer_segment: row.customer_segment || undefined,
    description: row.description || undefined,
    created_at: row.created_at.toISOString(),
  };
}

async function resolveUserSegment(userId: string): Promise<string> {
  const { rates } = await getEffectiveExchangeRates();
  const paid = paidOrderCondition();
  const net = netOrderRevenueExpr();
  const usd = buildUsdConversionSql(net, 'currency', rates);
  const [rows] = await db.$client.execute(
    `SELECT COUNT(*) AS total_orders,
            COALESCE(SUM(${usd}), 0) AS total_spent,
            MAX(created_at) AS last_order_at
     FROM orders
     WHERE user_id = ? AND ${paid}`,
    [userId],
  );
  const row = (rows as Array<{
    total_orders?: number | string;
    total_spent?: number | string;
    last_order_at?: Date | string | null;
  }>)[0];
  return computeCustomerTier({
    totalOrders: Number(row?.total_orders ?? 0),
    totalSpent: Number(row?.total_spent ?? 0),
    lastOrderAt: row?.last_order_at ?? null,
    createdAt: null,
  });
}

async function matchesCustomerSegment(
  requiredSegment: string | null | undefined,
  options?: CouponValidationOptions,
): Promise<boolean> {
  const normalizedRequired = String(requiredSegment ?? '').trim().toLowerCase();
  if (!normalizedRequired || normalizedRequired === 'all') return true;
  if (options?.customerSegment) {
    return options.customerSegment.trim().toLowerCase() === normalizedRequired;
  }
  if (options?.userId) {
    const actual = await resolveUserSegment(options.userId);
    return actual.toLowerCase() === normalizedRequired;
  }
  return false;
}

export async function listCoupons(options: {
  page?: number;
  pageSize?: number;
  search?: string;
  isActive?: boolean;
} = {}) {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const { demoStore } = await import('@/lib/demo/commerce');
    const rows = demoStore().coupons.map((c) => ({ ...c, value: c.discount, usage_count: c.is_used ? 1 : 0, usage_limit: 1000, is_active: !c.is_used }));
    return { data: rows, total: rows.length } as never;
  }
  try {
    const page = Math.max(1, Math.floor(options.page ?? 1));
    const pageSize = Math.min(200, Math.max(1, Math.floor(options.pageSize ?? 50)));
    const offset = (page - 1) * pageSize;

    const whereParts = [] as ReturnType<typeof eq>[];
    if (typeof options.isActive === "boolean") {
      whereParts.push(eq(coupons.is_active, options.isActive));
    }
    if (options.search) {
      const q = `%${options.search}%`;
      // 命中 code / description / campaign_name 三个常见查询字段。
      whereParts.push(
        or(
          like(coupons.code, q),
          like(coupons.description, q),
          like(coupons.campaign_name, q),
        )!,
      );
    }
    const whereExpr = whereParts.length === 0
      ? undefined
      : whereParts.length === 1
        ? whereParts[0]
        : and(...whereParts);

    const totalQuery = whereExpr
      ? db.select({ total: sql<number>`COUNT(*)` }).from(coupons).where(whereExpr)
      : db.select({ total: sql<number>`COUNT(*)` }).from(coupons);
    const [{ total }] = await totalQuery;

    const listQuery = whereExpr
      ? db.select().from(coupons).where(whereExpr)
      : db.select().from(coupons);
    const rows = await listQuery
      .orderBy(desc(coupons.created_at))
      .limit(pageSize)
      .offset(offset);

    return {
      data: rows || [],
      total: Number(total) || 0,
      page,
      pageSize,
      error: null,
    };
  } catch (error) {
    return { data: [], total: 0, page: 1, pageSize: 50, error };
  }
}

export async function createCoupon(input: CouponInput) {
  const code = String(input.code ?? '').trim().toUpperCase();
  if (!code) {
    throw new ValidationError('优惠码不能为空');
  }
  const validated = validateCouponFields(input, { requireCore: true });

  const [existing] = await db.select({ id: coupons.id }).from(coupons)
    .where(eq(coupons.code, code)).limit(1);
  if (existing) throw new ConflictError('优惠码已存在');

  const id = randomUUID();
  await db.insert(coupons).values({
    id,
    code,
    type: validated.type!,
    value: validated.value!,
    min_order_amount: validated.min_order_amount ?? '0.00',
    max_discount: validated.max_discount ?? null,
    usage_limit: validated.usage_limit ?? 0,
    starts_at: validated.starts_at ?? null,
    expires_at: validated.expires_at ?? null,
    is_active: input.is_active ?? true,
    campaign_source: normalizeOptionalString(input.campaign_source) ?? null,
    campaign_name: normalizeOptionalString(input.campaign_name) ?? null,
    customer_segment: normalizeOptionalString(input.customer_segment) ?? null,
    description: normalizeOptionalString(input.description) ?? null,
  });
  const [data] = await db.select().from(coupons).where(eq(coupons.id, id)).limit(1);
  return data;
}

export async function updateCoupon(id: string, input: Partial<CouponInput>) {
  const [existing] = await db.select().from(coupons).where(eq(coupons.id, id)).limit(1);
  if (!existing) {
    throw new NotFoundError('优惠券不存在');
  }

  const existingType: 'percentage' | 'fixed' = existing.type === 'fixed' ? 'fixed' : 'percentage';
  const validated = validateCouponFields(input, { requireCore: false, existingType });

  // Also check cross-field percentage cap if type changes to percentage without new value
  if (validated.type === 'percentage' && validated.value === undefined) {
    if (Number(existing.value) > 100) {
      throw new ValidationError('百分比折扣不能超过 100');
    }
  }

  // Validate effective starts_at / expires_at window against existing dates
  const effectiveStarts = validated.starts_at !== undefined ? validated.starts_at : existing.starts_at;
  const effectiveExpires = validated.expires_at !== undefined ? validated.expires_at : existing.expires_at;
  if (effectiveStarts && effectiveExpires && effectiveExpires <= effectiveStarts) {
    throw new ValidationError('过期时间必须晚于开始时间');
  }

  const updateData: Record<string, unknown> = {};
  if (input.code !== undefined) {
    const normalizedCode = String(input.code).trim().toUpperCase();
    if (!normalizedCode) throw new ValidationError('优惠码不能为空');
    updateData.code = normalizedCode;
  }
  if (validated.type !== undefined) updateData.type = validated.type;
  if (validated.value !== undefined) updateData.value = validated.value;
  if (validated.min_order_amount !== undefined) updateData.min_order_amount = validated.min_order_amount;
  if (validated.max_discount !== undefined) updateData.max_discount = validated.max_discount;
  if (validated.usage_limit !== undefined) updateData.usage_limit = validated.usage_limit;
  if (validated.starts_at !== undefined) updateData.starts_at = validated.starts_at;
  if (validated.expires_at !== undefined) updateData.expires_at = validated.expires_at;
  if (input.is_active !== undefined) updateData.is_active = Boolean(input.is_active);
  if (input.description !== undefined) updateData.description = normalizeOptionalString(input.description);
  if (input.campaign_source !== undefined) updateData.campaign_source = normalizeOptionalString(input.campaign_source);
  if (input.campaign_name !== undefined) updateData.campaign_name = normalizeOptionalString(input.campaign_name);
  if (input.customer_segment !== undefined) updateData.customer_segment = normalizeOptionalString(input.customer_segment);

  if (Object.keys(updateData).length === 0) {
    throw new ValidationError('没有需要更新的字段');
  }

  await db.update(coupons).set(updateData).where(eq(coupons.id, id));
  const [data] = await db.select().from(coupons).where(eq(coupons.id, id)).limit(1);
  return data;
}

export async function deleteCoupon(id: string) {
  await db.delete(coupons).where(eq(coupons.id, id));
}

export async function validateCoupon(
  code: string,
  orderAmount: number,
  options?: CouponValidationOptions,
): Promise<CouponValidation> {
  const normalizedAmount = parseNonNegativeAmount(orderAmount);
  const now = options?.now ?? new Date();
  const [coupon] = await db.select().from(coupons)
    .where(eq(coupons.code, code.toUpperCase())).limit(1);

  if (!coupon) return { valid: false, message: '优惠码不存在' };
  if (!coupon.is_active) return { valid: false, message: '优惠码已失效' };

  if (coupon.starts_at && new Date(coupon.starts_at) > now) {
    return { valid: false, message: '优惠码尚未开始' };
  }

  if (coupon.expires_at && new Date(coupon.expires_at) < now) {
    return { valid: false, message: '优惠码已过期' };
  }

  if ((coupon.usage_limit ?? 0) > 0 && (coupon.used_count || 0) >= (coupon.usage_limit ?? 0)) {
    return { valid: false, message: '优惠码已达使用上限' };
  }

  if (!(await matchesCustomerSegment(coupon.customer_segment, options))) {
    return { valid: false, message: '该优惠码仅限指定客户群体使用' };
  }

  const minAmount = parseNonNegativeAmount(coupon.min_order_amount);
  if (normalizedAmount < minAmount) {
    return { valid: false, message: `订单金额需$${minAmount.toFixed(2)} 才能使用此优惠码` };
  }

  let discount = 0;
  if (coupon.type === 'fixed') {
    discount = parseNonNegativeAmount(coupon.value);
  } else {
    const percentage = Math.min(parseNonNegativeAmount(coupon.value), 100);
    discount = normalizedAmount * (percentage / 100);
    if (coupon.max_discount) {
      discount = Math.min(discount, parseNonNegativeAmount(coupon.max_discount));
    }
  }

  discount = Math.min(discount, normalizedAmount);
  discount = Math.round(discount * 100) / 100;

  return { valid: true, coupon: toCoupon(coupon), discount, message: `优惠码可用，折扣 $${discount.toFixed(2)}` };
}

export async function consumeCouponInTransaction(
  id: string,
  tx: DbTx,
  options?: CouponValidationOptions,
) {
  const now = options?.now ?? new Date();
  const [current] = await tx.select({
    used_count: coupons.used_count,
    usage_limit: coupons.usage_limit,
    is_active: coupons.is_active,
    starts_at: coupons.starts_at,
    expires_at: coupons.expires_at,
    customer_segment: coupons.customer_segment,
  }).from(coupons).where(eq(coupons.id, id)).for("update").limit(1);

  if (!current) throw new Error("优惠券不存在");
  if (!current.is_active) throw new Error("优惠券已失效");
  if (current.starts_at && new Date(current.starts_at) > now) throw new Error("优惠券尚未开始");
  if (current.expires_at && new Date(current.expires_at) < now) throw new Error("优惠券已过期");
  if ((current.usage_limit ?? 0) > 0 && (current.used_count ?? 0) >= (current.usage_limit ?? 0)) {
    throw new Error("优惠券已达使用上限");
  }
  if (!(await matchesCustomerSegment(current.customer_segment, options))) {
    throw new Error("该优惠券仅限指定客户群体使用");
  }

  await tx.update(coupons)
    .set({ used_count: (current.used_count ?? 0) + 1 })
    .where(eq(coupons.id, id));
}

export async function consumeCoupon(id: string, options?: CouponValidationOptions) {
  return db.transaction((tx) => consumeCouponInTransaction(id, tx, options));
}

export interface CouponCampaignStats {
  couponId: string
  code: string
  campaignSource: string | null
  campaignName: string | null
  usedCount: number
  totalGmv: number
  totalDiscount: number
  orderCount: number
  baseCurrency?: 'USD'
  byCurrency?: Record<string, { gmv: number; discount: number; orderCount: number }>
}

export async function getCouponCampaignStats(): Promise<CouponCampaignStats[]> {
  const paidO = paidOrderCondition('o');
  const netO = netOrderRevenueExpr('o');
  const { rates } = await getEffectiveExchangeRates();

  const [rows] = await db.$client.execute(
    `SELECT
      c.id AS coupon_id,
      c.code,
      c.campaign_source,
      c.campaign_name,
      c.used_count,
      COALESCE(NULLIF(UPPER(o.currency), ''), 'USD') AS currency,
      COUNT(o.id) AS order_count,
      COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN ${netO} ELSE 0 END), 0) AS total_gmv,
      COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN COALESCE(o.discount_amount, 0) ELSE 0 END), 0) AS total_discount
    FROM coupons c
    LEFT JOIN orders o ON o.coupon_id = c.id AND ${paidO}
    GROUP BY c.id, c.code, c.campaign_source, c.campaign_name, c.used_count, COALESCE(NULLIF(UPPER(o.currency), ''), 'USD')`
  );

  const byCoupon = new Map<string, CouponCampaignStats>();
  for (const raw of (rows as Record<string, unknown>[]) || []) {
    const couponId = String(raw.coupon_id ?? raw.couponId ?? '');
    const orderCount = Number(raw.order_count ?? raw.orderCount ?? 0);
    const rawGmv = Number(raw.total_gmv ?? raw.totalGmv ?? 0);
    const rawDiscount = Number(raw.total_discount ?? raw.totalDiscount ?? 0);
    const currency = normalizeOrderCurrency(raw.currency);

    let entry = byCoupon.get(couponId);
    if (!entry) {
      entry = {
        couponId,
        code: String(raw.code ?? ''),
        campaignSource: raw.campaign_source != null ? String(raw.campaign_source) : null,
        campaignName: raw.campaign_name != null ? String(raw.campaign_name) : null,
        usedCount: Number(raw.used_count ?? raw.usedCount ?? 0),
        totalGmv: 0,
        totalDiscount: 0,
        orderCount: 0,
        baseCurrency: 'USD',
        byCurrency: {},
      };
      byCoupon.set(couponId, entry);
    }

    if (orderCount > 0) {
      entry.orderCount += orderCount;
      entry.totalGmv += convertToUsd(rawGmv, currency, rates);
      entry.totalDiscount += convertToUsd(rawDiscount, currency, rates);
      const prev = entry.byCurrency![currency] ?? { gmv: 0, discount: 0, orderCount: 0 };
      entry.byCurrency![currency] = {
        gmv: Math.round((prev.gmv + rawGmv) * 100) / 100,
        discount: Math.round((prev.discount + rawDiscount) * 100) / 100,
        orderCount: prev.orderCount + orderCount,
      };
    }
  }

  return Array.from(byCoupon.values())
    .map((item) => ({
      ...item,
      totalGmv: Math.round(item.totalGmv * 100) / 100,
      totalDiscount: Math.round(item.totalDiscount * 100) / 100,
    }))
    .sort((a, b) => b.totalGmv - a.totalGmv);
}

function generateBatchCode(prefix: string, index: number): string {
  const suffix = randomBytes(8).toString("hex").toUpperCase();
  return `${prefix}-${String(index + 1).padStart(3, "0")}-${suffix}`;
}

export async function batchCreateCoupons(input: BatchCouponInput) {
  const prefix = String(input.prefix ?? '').trim().toUpperCase();
  if (!prefix || prefix.length > 30) {
    throw new ValidationError('前缀不能为空且长度不能超过 30');
  }
  const count = Number(input.count);
  if (!Number.isInteger(count) || count < 1 || count > MAX_BATCH_COUPON_COUNT) {
    throw new ValidationError(`批量生成数量必须是 1 到 ${MAX_BATCH_COUPON_COUNT} 之间的整数`);
  }
  validateCouponFields(input, { requireCore: true });

  const codes: string[] = [];
  const errors: { index: number; error: string }[] = [];

  for (let i = 0; i < count; i++) {
    let code: string;
    let lastError: Error | null = null;
    let retries = 3;
    while (retries > 0) {
      code = generateBatchCode(prefix, i);
      try {
        await createCoupon({
          code,
          type: input.type,
          value: input.value,
          min_order_amount: input.min_order_amount,
          max_discount: input.max_discount,
          usage_limit: input.usage_limit,
          starts_at: input.starts_at,
          expires_at: input.expires_at,
          campaign_source: input.campaign_source,
          campaign_name: input.campaign_name,
          customer_segment: input.customer_segment,
          description: input.description,
        });
        codes.push(code);
        lastError = null;
        break;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error("Unknown error");
        retries--;
      }
    }
    if (lastError) {
      errors.push({ index: i, error: lastError.message });
    }
  }

  return { created: codes.length, codes, errors: errors.length > 0 ? errors : undefined };
}
