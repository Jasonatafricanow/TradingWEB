import { NextRequest, NextResponse } from "next/server";
import { getPaymentProvider, type PaymentProviderType } from "@/services/payment/payment-service";
import type { PayPalProvider } from "@/services/payment/paypal-provider";
import type { StripeProvider } from "@/services/payment/stripe-provider";
import { getOrder, markOrderPaidIfNotAlready } from "@/services/orders/order-service";
import { assertPaymentMatchesOrder, isValidProviderPaymentId } from "@/services/payment/payment-validation";

function redirect(path: string, base: string) {
  return NextResponse.redirect(new URL(path, process.env.NEXT_PUBLIC_SITE_URL || base));
}

/**
 * GET /api/payment/callback — 支付成功后 PayPal/Stripe 重定向回本站
 *
 * ⚠️ 回调请求不带 Authorization header（由 PayPal/Stripe 发起重定向），
 *    因此不调用 requireUser。订单归属通过 provider 返回的 reference_id
 *    与 order.id 比对来验证。
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const provider = searchParams.get("provider") as PaymentProviderType | null;
    const orderId = searchParams.get("order_id");
    const paymentId = searchParams.get("token") || searchParams.get("paymentId") || searchParams.get("session_id");

    if (!provider || !orderId) {
      return redirect("/orders?payment=error", request.url);
    }

    const encodedOrderId = encodeURIComponent(orderId);

    // 查询订单（不校验 user_id，因为回调无 auth header）
    const order = await getOrder(orderId);
    if (!order) {
      return redirect(`/orders?payment=error&reason=not_found&order_id=${encodedOrderId}`, request.url);
    }

    // 幂等：已支付直接跳成功
    if (order.payment_status === "paid") {
      return redirect(`/orders?payment=success&order_id=${encodedOrderId}`, request.url);
    }

    if (!paymentId || !isValidProviderPaymentId(paymentId)) {
      console.warn("[callback] Invalid paymentId format:", { provider, orderId });
      return redirect(`/orders?payment=error&reason=invalid_payment_id&order_id=${encodedOrderId}`, request.url);
    }

    // Where the unpaid order already stores an expected provider checkout/order ID,
    // verify paymentId matches it before invoking any provider API.
    if (order.payment_id && order.payment_id !== paymentId) {
      console.warn("[callback] Provider paymentId mismatch against order.payment_id:", { provider, orderId });
      return redirect(`/orders?payment=error&reason=payment_id_mismatch&order_id=${encodedOrderId}`, request.url);
    }

    // ── PayPal ──
    if (provider === "paypal") {
      const clientId = process.env.PAYPAL_CLIENT_ID;
      const clientSecret = process.env.PAYPAL_CLIENT_SECRET;
      if (clientId && clientSecret) {
        const pp = getPaymentProvider("paypal", { clientId, clientSecret, sandbox: process.env.PAYPAL_SANDBOX !== "false" }) as PayPalProvider | null;
        if (pp) {
          // 先尝试 capture；如果已 captured（重试/浏览器刷新），用 verifyPayment 确认
          let result = await pp.capturePayment(paymentId);
          if (result.captureStatus !== "COMPLETED" && result.status !== "paid") {
            result = await pp.verifyPayment(paymentId);
          }

          const check = assertPaymentMatchesOrder(result, {
            id: order.id,
            total_amount: order.total_amount,
            currency: order.currency,
            payment_status: order.payment_status,
          });

          if (!check.ok) {
            console.warn("[callback] PayPal mismatch:", check.reason, check.detail, { orderId, paymentId });
            return redirect(`/orders?payment=error&reason=${encodeURIComponent(check.reason)}&order_id=${encodedOrderId}`, request.url);
          }

          // 原子翻转：并发 callback/webhook 只有第一个成功
          const finalized = await markOrderPaidIfNotAlready(orderId, {
            payment_id: result.transactionId || paymentId,
            source: "paypal_callback",
            external_payment_confirmed: true,
          });
          if (finalized.conflict) {
            return redirect(`/orders?payment=error&reason=payment_conflict&order_id=${encodedOrderId}`, request.url);
          }

          return redirect(`/orders?payment=success&order_id=${encodedOrderId}`, request.url);
        }
      }
    }

    // ── Stripe ──
    if (provider === "stripe") {
      const publicKey = process.env.STRIPE_PUBLIC_KEY;
      const secretKey = process.env.STRIPE_SECRET_KEY;
      if (publicKey && secretKey) {
        const sp = getPaymentProvider("stripe", { publicKey, secretKey, sandbox: process.env.STRIPE_SANDBOX !== "false" }) as StripeProvider | null;
        if (sp) {
          const result = await sp.verifyPayment(paymentId);

          const check = assertPaymentMatchesOrder(result, {
            id: order.id,
            total_amount: order.total_amount,
            currency: order.currency,
            payment_status: order.payment_status,
          });

          if (!check.ok) {
            console.warn("[callback] Stripe mismatch:", check.reason, check.detail, { orderId, paymentId });
            return redirect(`/orders?payment=error&reason=${encodeURIComponent(check.reason)}&order_id=${encodedOrderId}`, request.url);
          }

          // 原子翻转：并发 callback/webhook 只有第一个成功
          const finalized = await markOrderPaidIfNotAlready(orderId, {
            payment_id: paymentId,
            source: "stripe_callback",
            external_payment_confirmed: true,
          });
          if (finalized.conflict) {
            return redirect(`/orders?payment=error&reason=payment_conflict&order_id=${encodedOrderId}`, request.url);
          }

          return redirect(`/orders?payment=success&order_id=${encodedOrderId}`, request.url);
        }
      }
    }

    return redirect(`/orders?payment=error&order_id=${encodedOrderId}`, request.url);
  } catch (err) {
    console.error("[callback] unhandled error:", err);
    return redirect("/orders?payment=error", request.url);
  }
}
