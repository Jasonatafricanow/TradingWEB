import { NextRequest, NextResponse } from "next/server"
import { API_MESSAGES } from "@/lib/api-messages"
import { requireUser, errorResponse } from "@/services/auth/auth-middleware"
import { db } from "@/lib/db"
import { eq, and, inArray } from "drizzle-orm"
import { orders, refunds } from "@/storage/database/shared/schema"
import { randomUUID } from "node:crypto"
import { recordRefundRequestedEvent } from "@/services/notifications/order-notification-service"
import { formatCents, parseMoneyToCents } from "@/services/orders/order-money"
import { RefundStatus } from "@/lib/enums"

const ACTIVE_REFUND_STATUSES = [
  RefundStatus.Pending,
  RefundStatus.Approved,
  RefundStatus.Returned,
  "processing",
  RefundStatus.Completed,
] as const

// POST /api/refunds — 用户提交退款申请
export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request)
    const body = await request.json().catch(() => null)
    const rawOrderId = body && typeof body === "object" ? (body as { order_id?: unknown }).order_id : undefined
    const rawReason = body && typeof body === "object" ? (body as { reason?: unknown }).reason : undefined
    const rawAmount = body && typeof body === "object" ? (body as { amount?: unknown }).amount : undefined

    const orderId = typeof rawOrderId === "string" ? rawOrderId.trim() : ""
    const reason = typeof rawReason === "string" ? rawReason.trim().slice(0, 1000) : ""

    if (!orderId || !reason) {
      return NextResponse.json({ error: "order_id and reason are required" }, { status: 400 })
    }

    const { IS_DEMO_MODE } = await import("@/config/constants")
    if (IS_DEMO_MODE) {
      const { demoGetOrder, demoCreateRefund } = await import("@/lib/demo/commerce")
      const o = demoGetOrder(orderId)
      if (!o) return NextResponse.json({ error: API_MESSAGES.orderNotFound }, { status: 404 })
      if (o.user_id !== user.id) return NextResponse.json({ error: API_MESSAGES.refundForbidden }, { status: 403 })
      if ((o as { source?: string }).source === "pos") {
        return NextResponse.json({ error: API_MESSAGES.posOrderReturnWorkflowRequired }, { status: 409 })
      }
      if (o.has_refund) return NextResponse.json({ error: API_MESSAGES.refundAlreadyRequested }, { status: 409 })
      if (o.payment_status !== "paid" || (o.status !== "paid" && o.status !== "processing")) {
        return NextResponse.json({ error: API_MESSAGES.orderNotRefundable }, { status: 400 })
      }
      return NextResponse.json({ data: demoCreateRefund(orderId, reason) })
    }

    const outcome = await db.transaction(async (tx) => {
      // Lock the parent order row so concurrent refund requests serialize cleanly.
      const [order] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .for("update")
        .limit(1)

      if (!order) {
        return { error: "Order not found", status: 404 as const }
      }
      if (order.user_id !== user.id) {
        return { error: "Unauthorized", status: 403 as const }
      }
      if (order.source === "pos") {
        return { error: API_MESSAGES.posOrderReturnWorkflowRequired, status: 409 as const }
      }
      if (order.payment_status !== "paid" || (order.status !== "paid" && order.status !== "processing")) {
        return { error: "Order cannot be refunded", status: 400 as const }
      }

      const externalCents = parseMoneyToCents(String(order.total_amount ?? "0.00"))
      const walletCents = parseMoneyToCents(String(order.wallet_amount ?? "0.00"))
      const refundableCapCents = externalCents + walletCents

      let requestedCents: number
      if (rawAmount === undefined || rawAmount === null || rawAmount === "") {
        requestedCents = refundableCapCents
      } else {
        const parsed = parseMoneyToCents(String(rawAmount))
        if (parsed === 0 && externalCents === 0 && refundableCapCents > 0) {
          requestedCents = refundableCapCents
        } else if (parsed <= 0) {
          return { error: API_MESSAGES.invalidRefundAmount, status: 400 as const }
        } else {
          requestedCents = parsed
        }
      }

      const existingRefunds = await tx
        .select({ amount: refunds.amount, status: refunds.status })
        .from(refunds)
        .where(and(
          eq(refunds.order_id, orderId),
          inArray(refunds.status, [...ACTIVE_REFUND_STATUSES]),
        ))
        .for("update")

      let inFlightCents = 0
      let completedRowsCents = 0
      for (const row of existingRefunds) {
        const cents = parseMoneyToCents(String(row.amount ?? "0.00"))
        if (row.status === RefundStatus.Completed) completedRowsCents += cents
        else inFlightCents += cents
      }

      const effectiveRefundedCents = Math.max(
        completedRowsCents,
        parseMoneyToCents(String(order.refunded_total ?? "0.00")),
      )
      const committedCents = effectiveRefundedCents + inFlightCents

      if (requestedCents <= 0 || committedCents + requestedCents > refundableCapCents) {
        return { error: API_MESSAGES.refundExceedsBalance, status: 409 as const }
      }

      const id = randomUUID()
      const amountStr = formatCents(requestedCents)
      await tx.insert(refunds).values({
        id,
        order_id: orderId,
        user_id: user.id,
        reason,
        amount: amountStr,
        status: RefundStatus.Pending,
      } as typeof refunds.$inferInsert)

      await tx.update(orders).set({ has_refund: true }).where(eq(orders.id, orderId))
      await recordRefundRequestedEvent(order, { id, amount: amountStr }, tx)

      const [data] = await tx.select().from(refunds).where(eq(refunds.id, id)).limit(1)
      return { data, status: 200 as const }
    })

    if ("error" in outcome) {
      return NextResponse.json({ error: outcome.error }, { status: outcome.status })
    }
    return NextResponse.json({ data: outcome.data })
  } catch (err) {
    return errorResponse(err)
  }
}
