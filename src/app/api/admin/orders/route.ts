import { NextRequest, NextResponse } from "next/server";
import { requireUser, requireStaffRole, errorResponse, AuthError } from "@/services/auth/auth-middleware";
import { listOrdersPaginated, listAllOrders, getOrderViewCounts } from "@/services/admin/orders-service";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { db } from "@/lib/db";
import { orders, orderItems, orderTimeline, products, stores } from "@/storage/database/shared/schema";
import { eq, inArray } from "drizzle-orm";
import { emptyToNull, moneyOrZero, dateOrNull } from "@/lib/sanitize";
import { allocateInventory } from "@/services/inventory/inventory-allocation-service";
import { logActionSafely } from "@/services/admin/audit-service";
import { TIMELINE_MESSAGES } from "@/lib/api-messages";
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
      } catch (err) {
        console.warn("[admin/orders] buyer user lookup failed, falling back to guest:", err);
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

    interface RawManualOrderItem {
      product_id?: unknown;
      variant_id?: unknown;
      product_title?: unknown;
      sku?: unknown;
      quantity?: unknown;
      unit_price?: unknown;
    }
    const rawItems: RawManualOrderItem[] = Array.isArray(body.items) ? body.items : [];
    const normalizedItems = rawItems.map((item, idx) => {
      const productId = typeof item.product_id === "string" ? item.product_id.trim() : "";
      if (!productId) throw new ValidationError(`Item #${idx + 1} requires product_id`);
      const quantity = Number(item.quantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new ValidationError(`Item #${idx + 1} quantity must be a positive integer`);
      }
      const unitPrice = Number(item.unit_price);
      if (!Number.isFinite(unitPrice) || unitPrice < 0) {
        throw new ValidationError(`Item #${idx + 1} unit_price must be a non-negative number`);
      }
      const variantId = typeof item.variant_id === "string" && item.variant_id.trim() ? item.variant_id.trim() : null;
      const title = typeof item.product_title === "string" && item.product_title.trim() ? item.product_title.trim().slice(0, 255) : productId;
      const sku = typeof item.sku === "string" && item.sku.trim() ? item.sku.trim().slice(0, 100) : null;
      return {
        productId,
        variantId,
        title,
        sku,
        quantity,
        unitPriceCents: Math.round(unitPrice * 100),
      };
    });

    const shippingCostStr = moneyOrZero(body.shipping_cost);
    const itemsTotalCents = normalizedItems.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);
    const computedTotal = normalizedItems.length > 0 && (body.total_amount === undefined || body.total_amount === null || body.total_amount === "")
      ? ((itemsTotalCents + Math.round(Number(shippingCostStr) * 100)) / 100).toFixed(2)
      : moneyOrZero(body.total_amount);

    const allowShortfall = body.allow_shortfall === true && (user.role === "admin" || user.role === "manager");

    const orderData = {
      id: orderId,
      order_no: orderNo,
      user_id: userId,
      store_id: resolvedStoreId,
      source: body.source || "web",
      status,
      payment_status: paymentStatus,
      financial_status: financialStatus,
      payment_method: emptyToNull(body.payment_method),
      currency: typeof body.currency === "string" && body.currency.trim() ? body.currency.trim().toUpperCase() : "USD",
      total_amount: computedTotal,
      buyer_email: emptyToNull(body.buyer_email),
      buyer_name: emptyToNull(body.buyer_name),
      buyer_phone: emptyToNull(body.buyer_phone),
      delivery_zone_id: emptyToNull(body.delivery_zone_id),
      shipping_cost: shippingCostStr,
      delivery_date: dateOrNull(body.delivery_date),
      delivery_time_slot: emptyToNull(body.delivery_time_slot),
      shipping_address: shippingAddress as typeof orders.$inferInsert["shipping_address"],
      notes: emptyToNull(body.notes),
      ...(paymentStatus === "paid" ? { paid_at: new Date() } : {}),
    };

    await db.transaction(async (tx) => {
      await tx.insert(orders).values(orderData);
      if (normalizedItems.length > 0) {
        const productIds = [...new Set(normalizedItems.map((item) => item.productId))];
        const productRows = await tx
          .select({ id: products.id, type: products.type })
          .from(products)
          .where(inArray(products.id, productIds));
        const productTypeMap = new Map(productRows.map((p) => [p.id, p.type || "physical"]));

        await tx.insert(orderItems).values(
          normalizedItems.map((item) => ({
            id: randomUUID(),
            order_id: orderId,
            product_id: item.productId,
            variant_id: item.variantId,
            product_title: item.title,
            product_title_en: item.title,
            product_type: productTypeMap.get(item.productId) || "physical",
            quantity: item.quantity,
            unit_price: (item.unitPriceCents / 100).toFixed(2),
            subtotal: ((item.unitPriceCents * item.quantity) / 100).toFixed(2),
          })),
        );
        if (paymentStatus === "paid") {
          await allocateInventory({
            storeId: resolvedStoreId,
            lines: normalizedItems.map((item) => ({
              productId: item.productId,
              variantId: item.variantId,
              productType: productTypeMap.get(item.productId) || "physical",
              title: item.title,
              quantity: item.quantity,
            })),
            operatorId: user.staffId || user.id,
            referenceType: "order",
            referenceId: orderId,
            note: `Manual admin order ${orderNo}`,
            allowShortfall,
          }, undefined, tx);
        }
      }
      await tx.insert(orderTimeline).values({
        id: randomUUID(),
        order_id: orderId,
        action: "created",
        description: TIMELINE_MESSAGES.manualOrderCreated(normalizedItems.length),
        new_value: status,
        operator_id: user.staffId || user.id,
      });
    });

    await logActionSafely({
      userId: user.id,
      action: "order.create_manual",
      entityType: "order",
      entityId: orderId,
      details: {
        order_no: orderNo,
        status,
        payment_status: paymentStatus,
        total_amount: computedTotal,
        currency: orderData.currency,
        item_count: normalizedItems.length,
        store_id: resolvedStoreId,
      },
    });

    const [row] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    return NextResponse.json({ data: row });
  } catch (err: unknown) {
    const dbErr = err as { cause?: { code?: string; sqlMessage?: string } };
    console.error("Order insert failed:", err);
    console.error("Database cause:", dbErr?.cause);
    console.error("DB code:", dbErr?.cause?.code);
    console.error("DB message:", dbErr?.cause?.sqlMessage);
    return errorResponse(err);
  }
}
