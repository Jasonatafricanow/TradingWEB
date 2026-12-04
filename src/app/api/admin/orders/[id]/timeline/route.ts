import { NextResponse } from "next/server";
import { requireUser, requireStaffRole, errorResponse, AuthError } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { NotFoundError } from "@/lib/errors";
import { db } from '@/lib/db';
import { eq, desc } from 'drizzle-orm';
import { orders, orderTimeline } from '@/storage/database/shared/schema';

async function assertOrderExistsInScope(orderId: string, allowedStoreId: string | null) {
  const [order] = await db
    .select({ id: orders.id, store_id: orders.store_id })
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);
  if (!order) {
    throw new NotFoundError("Order not found");
  }
  if (allowedStoreId && String(order.store_id || "") !== allowedStoreId) {
    throw new AuthError("Access denied for this store order", 403);
  }
  return order;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    await assertOrderExistsInScope(id, allowedStoreId);
    const data = await db.select().from(orderTimeline)
      .where(eq(orderTimeline.order_id, id))
      .orderBy(desc(orderTimeline.created_at));
    return NextResponse.json({ data: data || [] });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    await assertOrderExistsInScope(id, allowedStoreId);
    const body = await request.json();
    const { action, description } = body;

    await db.insert(orderTimeline).values({
      order_id: id,
      action: action || 'note',
      description: description || '',
      operator_id: user.id,
    });

    // Fetch the last inserted entry
    const [rows] = await db.$client.execute(
      'SELECT * FROM order_timeline WHERE order_id = ? ORDER BY created_at DESC LIMIT 1',
      [id]
    );
    const entry = (rows as Record<string, unknown>[])[0];
    return NextResponse.json({ data: entry });
  } catch (err) {
    return errorResponse(err);
  }
}