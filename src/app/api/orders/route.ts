import { createHash } from "node:crypto";
import { inArray } from "drizzle-orm";
import { runIdempotent } from "@/services/admin/pos-idempotency-service";
import { hashPosRequest } from "@/services/admin/pos-contracts";
import { NextResponse } from "next/server";
import { requireUser, errorResponse, AuthError } from "@/services/auth/auth-middleware";
import { listUserOrders, createOrder } from "@/services/orders/order-service";
import { resolveStaffStoreScope, STAFF_ORDER_READ_ROLES } from "@/services/admin/staff-store-scope";
import { db } from "@/lib/db";
import { orderItems } from "@/storage/database/shared/schema";
import { API_MESSAGES } from "@/lib/api-messages";
import { WalletInsufficientError } from "@/services/promotions/money-rules";

const ALLOWED_PUBLIC_ORDER_SOURCES = new Set(["web", "whatsapp", "direct"]);

function clampOrderLimit(raw: string | null): number {
  if (raw === null || raw.trim() === "") return 50;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 50;
  return Math.min(100, Math.max(1, Math.trunc(parsed)));
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status") || undefined;
    const source = searchParams.get("source") || undefined;
    const search = searchParams.get("search") || undefined;
    const limit = clampOrderLimit(searchParams.get("limit"));

    // 后台/POS员工仅可在授权角色、动态模块授权与门店范围内拉取订单
    if (user.staffId) {
      if (!STAFF_ORDER_READ_ROLES.has(user.role || "")) {
        throw new AuthError("Insufficient permissions", 403);
      }
      if (user.role === "manager") {
        const { managerMayUse } = await import("@/lib/admin-sections");
        const { loadManagerGrant } = await import("@/services/admin/role-permissions-service");
        if (!managerMayUse(await loadManagerGrant(), "/api/admin/orders")) {
          throw new AuthError("Insufficient permissions", 403);
        }
      }
      const { IS_DEMO_MODE } = await import("@/config/constants");
      if (IS_DEMO_MODE) {
        const { demoListOrders } = await import("@/lib/demo/commerce");
        let list = demoListOrders(undefined, status);
        if (source && source !== "all") {
          list = list.filter((o) => o.source === source);
        }
        if (search) {
          const q = search.trim().toLowerCase();
          list = list.filter(
            (o) =>
              o.order_no.toLowerCase().includes(q)
              || (o.buyer_phone || "").toLowerCase().includes(q)
              || o.buyer_name.toLowerCase().includes(q)
              || o.buyer_email.toLowerCase().includes(q),
          );
        }
        return NextResponse.json(
          list.slice(0, limit).map((o) => ({ ...o, items: o.order_items, order_items: o.order_items })),
        );
      }
      const allowedStoreId = await resolveStaffStoreScope(user);
      const conditions: string[] = [];
      const bindings: Array<string | number> = [];

      if (allowedStoreId) {
        conditions.push("store_id = ?");
        bindings.push(allowedStoreId);
      }
      if (source && source !== "all") {
        conditions.push("source = ?");
        bindings.push(source);
      }
      if (status && status !== "all") {
        conditions.push("status = ?");
        bindings.push(status);
      }
      if (search) {
        conditions.push("(order_no LIKE ? OR buyer_phone LIKE ? OR buyer_name LIKE ? OR buyer_email LIKE ?)");
        const q = `%${search.trim()}%`;
        bindings.push(q, q, q, q);
      }

      const whereClause = conditions.length > 0 ? "WHERE " + conditions.join(" AND ") : "";

      const [rows] = await db.$client.execute(
        `SELECT * FROM orders ${whereClause} ORDER BY created_at DESC LIMIT ?`,
        [...bindings, String(limit)]
      );

      const data = (rows as Record<string, unknown>[]) || [];
      const orderIds = data.map((order) => String(order.id ?? "")).filter(Boolean);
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
        const items = itemsByOrderId.get(String(order.id ?? "")) ?? [];
        return { ...order, items, order_items: items };
      });

      return NextResponse.json(withItems);
    }

    const result = await listUserOrders(user.id, status);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = await request.json();
    const { items, paymentMethod, buyerEmail, buyerName, buyerPhone, couponCode } = body;

    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    const mappedItems = items.map((item: { id?: string; product_id?: string; quantity?: number; variant_id?: string | null; delivery_method?: string | null }) => ({
      product_id: item.product_id || item.id || "",
      quantity: item.quantity || 1,
      variant_id: item.variant_id || null,
      delivery_method: item.delivery_method || null,
    }));

    if (mappedItems.some((item) => !item.product_id)) {
      return NextResponse.json({ error: "Invalid order item" }, { status: 400 });
    }

    const rawSource = typeof body.source === "string" ? body.source.trim().toLowerCase() : "";
    const safeSource = ALLOWED_PUBLIC_ORDER_SOURCES.has(rawSource) ? rawSource : "web";

    const input = {
      user_id: user.id,
      items: mappedItems,
      buyer_email: buyerEmail,
      buyer_name: buyerName,
      buyer_phone: buyerPhone,
      payment_method: paymentMethod,
      coupon_code: couponCode,
      source: safeSource,
      delivery_zone_id: body.delivery_zone_id,
      shipping_cost: body.shipping_cost,
      delivery_date: body.delivery_date,
      delivery_time_slot: body.delivery_time_slot,
      use_wallet: body.useWallet === true,
      affiliate_code: typeof body.affiliateCode === "string" ? body.affiliateCode : undefined,
    };
    const requestKey = request.headers.get("Idempotency-Key");
    if (requestKey && !/^[a-zA-Z0-9_-]{8,100}$/.test(requestKey)) return NextResponse.json({ error: API_MESSAGES.invalidIdempotencyKey }, { status: 400 });
    const result = requestKey ? await runIdempotent({
      key: `web:${createHash("sha256").update(`${user.id}:${requestKey}`).digest("hex")}`,
      operation: "web_checkout", storeId: null, requestHash: hashPosRequest(input),
    }, () => createOrder(input), { resourceType: "order", resourceId: result => result.id }) : await createOrder(input);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof WalletInsufficientError) {
      return NextResponse.json({ error: API_MESSAGES.walletUnavailable, code: "WALLET_INSUFFICIENT" }, { status: 409 });
    }
    return errorResponse(err);
  }
}
