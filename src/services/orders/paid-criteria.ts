import { sql, type SQL } from 'drizzle-orm';
import { orders } from '@/storage/database/shared/schema';
import { DEFAULT_RATES } from '@/config/currency';

// 统一“已成交订单”口径:线上已支付(payment_status)、后台确认收款(financial_status)、
// 或已进入处理/完成流程(status), 同时排除已取消(cancelled)及已全额退款(refunded)订单。
// 所有报表、看板、扣库存判断都必须引用这里,不要在各 service 里各自写 status='paid'。

/** 原生 SQL 片段版本,alias 为 orders 表别名(如 'o') */
export function paidOrderCondition(alias = ''): string {
  const p = alias ? `${alias}.` : '';
  return `((${p}payment_status = 'paid' OR ${p}financial_status = 'paid' OR ${p}status IN ('paid','processing','completed')) AND COALESCE(${p}status, '') != 'cancelled' AND COALESCE(${p}payment_status, '') != 'refunded' AND COALESCE(${p}financial_status, '') != 'refunded')`;
}

/** Drizzle 查询版本,用于 .where(and(...)) */
export function paidOrderWhere(): SQL {
  return sql`((${orders.payment_status} = 'paid' OR ${orders.financial_status} = 'paid' OR ${orders.status} IN ('paid','processing','completed')) AND COALESCE(${orders.status}, '') != 'cancelled' AND COALESCE(${orders.payment_status}, '') != 'refunded' AND COALESCE(${orders.financial_status}, '') != 'refunded')`;
}

/** 单笔订单净收入 SQL 表达式（扣除部分退款，不低于 0） */
export function netOrderRevenueExpr(alias = ''): string {
  const p = alias ? `${alias}.` : '';
  return `GREATEST(0, COALESCE(${p}total_amount, 0) - COALESCE(${p}refunded_total, 0))`;
}

/** 规范化货币代码（默认 USD） */
export function normalizeOrderCurrency(currency: unknown): string {
  const code = String(currency ?? '').trim().toUpperCase();
  return code || 'USD';
}

/**
 * 将任意币种金额按汇率表（1 USD = rate 单位外币）换算为基准币种 USD。
 * 未命中已知汇率时回退原值（避免静默清零）。
 */
export function convertToUsd(
  amount: number,
  currency: unknown,
  rates: Record<string, number> = DEFAULT_RATES,
): number {
  const numeric = Number(amount);
  if (!Number.isFinite(numeric) || numeric === 0) return 0;
  const code = normalizeOrderCurrency(currency);
  if (code === 'USD') return numeric;
  const rate = rates[code];
  if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
    return numeric / rate;
  }
  return numeric;
}

/**
 * 将按币种分组的金额行汇总为 USD 总额与各币种明细。
 */
export function aggregateCurrencyAmounts(
  rows: Array<{ currency?: unknown; amount?: unknown; total?: unknown; value?: unknown }>,
  rates: Record<string, number> = DEFAULT_RATES,
): { usdTotal: number; byCurrency: Record<string, number> } {
  const byCurrency: Record<string, number> = {};
  let usdTotal = 0;
  for (const row of rows) {
    const code = normalizeOrderCurrency(row.currency);
    const raw = Number(row.amount ?? row.total ?? row.value ?? 0);
    if (!Number.isFinite(raw) || raw === 0) continue;
    byCurrency[code] = Math.round(((byCurrency[code] || 0) + raw) * 100) / 100;
    usdTotal += convertToUsd(raw, code, rates);
  }
  return {
    usdTotal: Math.round(usdTotal * 100) / 100,
    byCurrency,
  };
}

/**
 * 构造安全的 SQL 表达式，将指定金额表达式按 currency 列换算为 USD。
 * 币种代码严格限定为 3 位大写字母，汇率限定为有限正数，杜绝注入。
 */
export function buildUsdConversionSql(
  amountExpr: string,
  currencyCol: string,
  rates: Record<string, number> = DEFAULT_RATES,
): string {
  const cases = Object.entries(rates)
    .filter(([code, rate]) => /^[A-Z]{3}$/.test(code) && typeof rate === 'number' && Number.isFinite(rate) && rate > 0)
    .map(([code, rate]) => `WHEN '${code}' THEN (${amountExpr}) / ${rate}`)
    .join(' ');
  if (!cases) return `(${amountExpr})`;
  return `(CASE UPPER(COALESCE(NULLIF(${currencyCol}, ''), 'USD')) ${cases} ELSE (${amountExpr}) END)`;
}
