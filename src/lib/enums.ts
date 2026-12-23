/**
 * 跨模块状态机常量与联合类型。
 *
 * 设计原则：
 * 1. as const + 派生联合类型，让 TS 在编译期捕捉拼错的字符串。
 * 2. 与 schema.ts 中 default(...) 字符串保持一致；schema 改动时同步更新本文件。
 * 3. 不在 service 内使用裸字符串 — 用 `OrderStatus.Paid` 代替 `"paid"`。
 * 4. 提供 isXxx(value) 守卫，让边界检查更易读。
 *
 * 与 POS DeliveryLifecycleState 的关系：
 *  - POS 一套（pending/accepted/in_flight/sent/...）只活在 pos_* 表与 /api/admin/pos/*。
 *  - 本文件覆盖 storefront / 后台管理 / 财务报表所用的"客户可见"状态。
 *  - 跨边界映射见 src/services/admin/pos-to-storefront-status.ts（待补）。
 */

// ─── 订单主状态 ────────────────────────────────────────────
export const OrderStatus = {
  Pending: "pending",
  Paid: "paid",
  Processing: "processing",
  Completed: "completed",
  Cancelled: "cancelled",
  Refunded: "refunded",
  Delivering: "delivering",
  Delivered: "delivered",
  DeliveryFailed: "delivery_failed",
} as const;
export type OrderStatus = typeof OrderStatus[keyof typeof OrderStatus];

// ─── 订单财务状态 ──────────────────────────────────────────
export const FinancialStatus = {
  Pending: "pending",
  Paid: "paid",
  Refunded: "refunded",
  PartiallyRefunded: "partially_refunded",
  Voided: "voided",
} as const;
export type FinancialStatus = typeof FinancialStatus[keyof typeof FinancialStatus];

// ─── 订单支付状态 ──────────────────────────────────────────
export const PaymentStatus = {
  Unpaid: "unpaid",
  Paid: "paid",
  Refunded: "refunded",
  Failed: "failed",
} as const;
export type PaymentStatus = typeof PaymentStatus[keyof typeof PaymentStatus];

// ─── 退款状态 ──────────────────────────────────────────────
export const RefundStatus = {
  Pending: "pending",
  Approved: "approved",
  Rejected: "rejected",
  Returned: "returned",
  Completed: "completed",
} as const;
export type RefundStatus = typeof RefundStatus[keyof typeof RefundStatus];
