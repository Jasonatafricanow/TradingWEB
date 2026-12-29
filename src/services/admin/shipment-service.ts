import { db } from '@/lib/db';
import { and, eq, desc, isNull, or } from 'drizzle-orm';
import { shipments, shipmentItems, orders, stores } from '@/storage/database/shared/schema';
import { AuthError } from '@/services/auth/auth-middleware';
import { NotFoundError } from '@/lib/errors';
import { randomUUID } from 'node:crypto';

export function normalizeTrackingEvents(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) {
    return raw.filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object');
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object');
      }
      if (typeof parsed === 'string') {
        const inner = JSON.parse(parsed);
        if (Array.isArray(inner)) {
          return inner.filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object');
        }
      }
    } catch {
      return [];
    }
  }
  return [];
}

type ShipmentJoinRow = {
  shipments: typeof shipments.$inferSelect;
  orders: typeof orders.$inferSelect | null;
  stores: typeof stores.$inferSelect | null;
};

function flattenShipmentRow(row: ShipmentJoinRow) {
  return {
    ...row.shipments,
    tracking_events: normalizeTrackingEvents(row.shipments.tracking_events),
    order: row.orders ?? null,
    orders: row.orders ?? null,
    store: row.stores ?? null,
    stores: row.stores ?? null,
  };
}

function effectiveShipmentStoreId(row: { shipments: { store_id: string | null }; orders: { store_id: string | null } | null }): string | null {
  return row.shipments.store_id ?? row.orders?.store_id ?? null;
}

export async function listShipments(
  allowedStoreId?: string | null,
  options: { status?: string; offset?: number; limit?: number } = {},
) {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) return { data: [], error: null };
  try {
    const conditions = [];
    if (allowedStoreId) {
      conditions.push(
        or(
          eq(shipments.store_id, allowedStoreId),
          and(isNull(shipments.store_id), eq(orders.store_id, allowedStoreId)),
        ),
      );
    }
    if (options.status && options.status !== 'all') {
      conditions.push(eq(shipments.status, options.status));
    }

    const baseQuery = db
      .select()
      .from(shipments)
      .leftJoin(orders, eq(shipments.order_id, orders.id))
      .leftJoin(stores, eq(shipments.store_id, stores.id));
    const filteredQuery = conditions.length > 0 ? baseQuery.where(and(...conditions)) : baseQuery;
    const orderedQuery = filteredQuery.orderBy(desc(shipments.created_at), shipments.id);
    const hasLimit = typeof options.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0;
    const rows = hasLimit
      ? await orderedQuery.limit(Math.trunc(options.limit!)).offset(Math.max(0, Math.trunc(options.offset ?? 0)))
      : await orderedQuery;
    return { data: (rows || []).map(flattenShipmentRow), error: null };
  } catch (error) {
    return { data: [], error };
  }
}

export async function getShipment(id: string, allowedStoreId?: string | null) {
  try {
    const [row] = await db
      .select()
      .from(shipments)
      .leftJoin(orders, eq(shipments.order_id, orders.id))
      .leftJoin(stores, eq(shipments.store_id, stores.id))
      .where(eq(shipments.id, id))
      .limit(1);
    if (!row) {
      return { data: null, error: null };
    }
    if (allowedStoreId && String(effectiveShipmentStoreId(row) || '') !== allowedStoreId) {
      throw new AuthError('Access denied for this store shipment', 403);
    }
    const items = await db
      .select()
      .from(shipmentItems)
      .where(eq(shipmentItems.shipment_id, id));
    return { data: { ...flattenShipmentRow(row), items: items || [] }, error: null };
  } catch (error) {
    if (error instanceof AuthError) throw error;
    return { data: null, error };
  }
}

export async function createShipment(input: {
  order_id: string; store_id?: string; tracking_number?: string;
  carrier?: string; carrier_code?: string; status?: string;
  shipping_method?: string; estimated_delivery?: string;
  weight?: number; weight_unit?: string; package_count?: number;
  notes?: string; tracking_events?: Record<string, unknown>[];
}, allowedStoreId?: string | null) {
  const [order] = await db
    .select({ id: orders.id, store_id: orders.store_id })
    .from(orders)
    .where(eq(orders.id, input.order_id))
    .limit(1);
  if (!order) {
    throw new NotFoundError('Order not found');
  }
  if (allowedStoreId) {
    if (String(order.store_id || '') !== allowedStoreId) {
      throw new AuthError('Access denied for this store order', 403);
    }
    if (input.store_id && String(input.store_id) !== allowedStoreId) {
      throw new AuthError('Access denied for cross-store shipment', 403);
    }
  }

  const resolvedStoreId = allowedStoreId || input.store_id || order.store_id || null;
  const id = randomUUID();
  const normalizedEvents = input.tracking_events !== undefined
    ? normalizeTrackingEvents(input.tracking_events)
    : null;
  await db.insert(shipments).values({
    id,
    order_id: input.order_id,
    store_id: resolvedStoreId,
    tracking_number: input.tracking_number || null,
    carrier: input.carrier || null,
    carrier_code: input.carrier_code || null,
    status: input.status || 'pending',
    shipping_method: input.shipping_method || null,
    estimated_delivery: input.estimated_delivery ? new Date(input.estimated_delivery) : null,
    weight: input.weight ? String(input.weight) : null,
    weight_unit: input.weight_unit || 'kg',
    package_count: input.package_count || 1,
    notes: input.notes || null,
    tracking_events: normalizedEvents,
  });
  const [data] = await db.select().from(shipments).where(eq(shipments.id, id)).limit(1);
  return data ? { ...data, tracking_events: normalizeTrackingEvents(data.tracking_events) } : data;
}

export async function updateShipment(
  id: string,
  input: Record<string, unknown>,
  allowedStoreId?: string | null,
) {
  const [existing] = await db
    .select()
    .from(shipments)
    .leftJoin(orders, eq(shipments.order_id, orders.id))
    .where(eq(shipments.id, id))
    .limit(1);
  if (!existing) {
    throw new NotFoundError('Shipment not found');
  }
  if (allowedStoreId) {
    if (String(effectiveShipmentStoreId(existing) || '') !== allowedStoreId) {
      throw new AuthError('Access denied for this store shipment', 403);
    }
    if (input.store_id !== undefined && String(input.store_id || '') !== allowedStoreId) {
      throw new AuthError('Cannot reassign shipment to another store', 403);
    }
  }

  const updateData: Record<string, unknown> = {};
  const fields = [
    'tracking_number', 'carrier', 'carrier_code', 'status',
    'shipping_method', 'estimated_delivery', 'shipped_at', 'delivered_at',
    'weight', 'weight_unit', 'package_count', 'notes', 'tracking_events',
  ];
  for (const field of fields) {
    if (input[field] !== undefined) {
      if (['estimated_delivery', 'shipped_at', 'delivered_at'].includes(field)) {
        updateData[field] = input[field] ? new Date(input[field] as string) : null;
      } else if (field === 'tracking_events') {
        updateData[field] = input[field] === null ? null : normalizeTrackingEvents(input[field]);
      } else {
        updateData[field] = input[field];
      }
    }
  }
  if (input.store_id !== undefined && !allowedStoreId) {
    updateData.store_id = input.store_id;
  }
  if (Object.keys(updateData).length > 0) {
    await db.update(shipments).set(updateData).where(eq(shipments.id, id));
  }
  const [data] = await db.select().from(shipments).where(eq(shipments.id, id)).limit(1);
  return data ? { ...data, tracking_events: normalizeTrackingEvents(data.tracking_events) } : data;
}

export async function addTrackingEvent(
  id: string,
  event: { status: string; location?: string; timestamp: string; description?: string },
  allowedStoreId?: string | null,
) {
  const [existing] = await db
    .select()
    .from(shipments)
    .leftJoin(orders, eq(shipments.order_id, orders.id))
    .where(eq(shipments.id, id))
    .limit(1);
  if (!existing) throw new NotFoundError('Shipment not found');
  if (allowedStoreId && String(effectiveShipmentStoreId(existing) || '') !== allowedStoreId) {
    throw new AuthError('Access denied for this store shipment', 403);
  }
  const events = normalizeTrackingEvents(existing.shipments.tracking_events);
  events.push(event);
  await db.update(shipments).set({
    tracking_events: events,
    status: event.status || existing.shipments.status,
  }).where(eq(shipments.id, id));
  const [data] = await db.select().from(shipments).where(eq(shipments.id, id)).limit(1);
  return data ? { ...data, tracking_events: normalizeTrackingEvents(data.tracking_events) } : data;
}
