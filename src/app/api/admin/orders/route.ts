import { NextRequest, NextResponse } from "next/server";
import { requireUser, requireStaffRole, errorResponse, AuthError } from "@/services/auth/auth-middleware";
import { listOrdersPaginated, listAllOrders, getOrderViewCounts } from "@/services/admin/orders-service";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { db } from "@/lib/db";
import { orders, stores } from "@/storage/database/shared/schema";
import { eq } from "drizzle-orm";
import { emptyToNull, moneyOrZero, dateOrNull } from "@/lib/sanitize";
import { ValidationError } from "@/lib/errors";
import { randomUUID } from "node:crypto";



function generateOrderNo(): string {
  const now = new Date();
  const dateStr = now.getFullYear().toString() +
    String(now.getMonth() + 1).padStart(2, "0") +
    String(now.getDate()).padStart(2, "0");
  const random = Math.random().toString(36).substring(2, 8).toUpperCase();
  return "ORD" + dateStr + random;
}

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { searchParams } = new URL(request.url);

    // Saved Views 角标计数
    if (searchParams.get("view_counts")) {
      const counts = await getOrderViewCounts(allowedStoreId);
      return NextResponse.json({ data: counts });
    }

    const page = searchParams.get("page");
    if (page) {
      const result = await listOrdersPaginated({
        page: Number(page),
        limit: Number(searchParams.get("pageSize") || searchParams.get("limit")) || 20,
        status: searchParams.get("status") || undefined,
        search: searchParams.get("search") || undefined,
        date_from: searchParams.get("date_from") || undefined,
        date_to: searchParams.get("date_to") || undefined,
        sort_by: searchParams.get("sort_by") || undefined,
        sort_order: (searchParams.get("sort_order") as "asc" | "desc") || undefined,
        view: searchParams.get("view") || undefined,
        storeId: allowedStoreId,
      });
      return NextResponse.json(result);
    }
    
    const result = await listAllOrders(allowedStoreId);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const body = await request.json();

    // Enforce store scope: store-bound staff can only create orders for their own store
    const requestedStoreId = emptyToNull(body.store_id);
    let resolvedStoreId: string | null = null;
    if (allowedStoreId) {
      if (requestedStoreId && requestedStoreId !== allowedStoreId) {
        throw new AuthError("Access denied for this store", 403);
      }
      resolvedStoreId = allowedStoreId;
    } else if (requestedStoreId) {
      const [storeRow] = await db
        .select({ id: stores.id })
        .from(stores)
        .where(eq(stores.id, requestedStoreId))
        .limit(1);
      if (!storeRow) {
        throw new ValidationError("Invalid store_id");
      }
      resolvedStoreId = storeRow.id;
    }

    // Validate status & keep payment_status / financial_status consistent
    const ALLOWED_STATUSES = new Set([
      "pending", "paid", "processing", "completed", "cancelled",
      "refunded", "delivering", "delivered", "delivery_failed",
    ]);
    const status = typeof body.status === "string" && body.status.trim()
      ? body.status.trim()
      : "pending";
    if (!ALLOWED_STATUSES.has(status)) {
      throw new ValidationError("Invalid order status");
    }

    const ALLOWED_PAYMENT_STATUSES = new Set(["unpaid", "paid", "refunded", "partially_refunded"]);
    const rawPaymentStatus = typeof body.payment_status === "string" && body.payment_status.trim()
      ? body.payment_status.trim()
      : null;
    if (rawPaymentStatus && !ALLOWED_PAYMENT_STATUSES.has(rawPaymentStatus)) {
      throw new ValidationError("Invalid payment_status");
    }

    const paidImpliedStatuses = new Set(["paid", "processing", "completed", "delivering", "delivered"]);
    const paymentStatus = rawPaymentStatus
      ?? (status === "refunded" ? "refunded" : paidImpliedStatuses.has(status) ? "paid" : "unpaid");

    if (paidImpliedStatuses.has(status) && paymentStatus === "unpaid") {
      throw new ValidationError("Paid or fulfilled order status cannot have unpaid payment_status");
    }
    if (status === "refunded" && paymentStatus !== "refunded") {
      throw new ValidationError("Refunded order status must have refunded payment_status");
    }
    const financialStatus =
      paymentStatus === "paid" ? "paid" :
      paymentStatus === "refunded" ? "refunded" :
      paymentStatus === "partially_refunded" ? "partially_refunded" :
      "pending";
    
    // 按邮箱查找或创建客户
    let userId = body.user_id || "guest";
    if (body.buyer_email) {
      try {
        const [existing] = await db.$client.execute(
          'SELECT id FROM users WHERE email = ? LIMIT 1',
          [body.buyer_email]
        );
        const rows = existing as { id: string }[];
        if (rows.length > 0) {
          userId = rows[0].id;
        } else if (body.create_customer !== false) {
          // 自动创建用户记录
          const newId = randomUUID();
          await db.$client.execute(
            'INSERT INTO users (id, email, name, phone, created_at) VALUES (?, ?, ?, ?, NOW())',
            [newId, body.buyer_email, body.buyer_name || null, body.buyer_phone || null]
          );
          userId = newId;
        }
      } catch {
        // users table may not exist, fallback to guest
      }
    }
    
    const orderId = randomUUID();
    const orderNo = generateOrderNo();
    
    // 构建地址 JSON
    const shippingAddress = body.shipping_address ? {
      address_line1: body.shipping_address.address_line1,
      address_line2: body.shipping_address.address_line2 || null,
      city: body.shipping_address.city,
      state: body.shipping_address.state || null,
      zip: body.shipping_address.zip || null,
      country: body.shipping_address.country || "Moz",
      phone: body.buyer_phone || null,
    } : null;

    const orderData = {
      id: orderId,
      order_no: orderNo,
      user_id: userId,
      store_id: resolvedStoreId,
      source: body.source || "web",
      status,
      payment_status: paymentStatus,
      financial_status: financialStatus,
      currency: typeof body.currency === "string" && body.currency.trim() ? body.currency.trim().toUpperCase() : "USD",
      total_amount: moneyOrZero(body.total_amount),
      buyer_email: emptyToNull(body.buyer_email),
      buyer_name: emptyToNull(body.buyer_name),
      buyer_phone: emptyToNull(body.buyer_phone),
      delivery_zone_id: emptyToNull(body.delivery_zone_id),
      shipping_cost: moneyOrZero(body.shipping_cost),
      delivery_date: dateOrNull(body.delivery_date),
      delivery_time_slot: emptyToNull(body.delivery_time_slot),
      shipping_address: shippingAddress as any,
      notes: emptyToNull(body.notes),
    };

    await db.insert(orders).values(orderData);
    
    const [row] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    return NextResponse.json({ data: row });
  } catch (err: any) {
    console.error("Order insert failed:", err);
    console.error("Database cause:", err?.cause);
    console.error("DB code:", err?.cause?.code);
    console.error("DB message:", err?.cause?.sqlMessage);
    return errorResponse(err);
  }
}
