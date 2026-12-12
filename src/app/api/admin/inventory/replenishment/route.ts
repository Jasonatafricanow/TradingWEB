import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { IS_DEMO_MODE } from "@/config/constants";
import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import {
  createWebPurchaseOrder,
  getSkuInTransitSummary,
  type PurchaseOrderLineInput,
} from "@/services/admin/purchase-order-service";
import { ValidationError } from "@/lib/errors";
import { API_MESSAGES } from "@/lib/api-messages";

interface LowStockRow {
  inventory_id: string;
  product_id: string;
  variant_id: string | null;
  store_id: string | null;
  warehouse_id: string | null;
  stock: number;
  low_stock_threshold: number;
  product_title: string | null;
  variant_title: string | null;
  variant_sku: string | null;
  variant_barcode: string | null;
  store_name: string | null;
  store_warehouse_id: string | null;
  warehouse_name: string | null;
}

interface QuoteRow {
  id: string;
  supplier_id: string;
  supplier_name: string;
  supplier_code: string;
  product_id: string;
  variant_id: string | null;
  supplier_sku: string | null;
  purchase_unit: string;
  pack_size: number;
  moq: number;
  unit_price: string;
  currency: string;
  lead_time_days: number | null;
  is_preferred: number | boolean;
}

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);

    if (IS_DEMO_MODE) {
      return NextResponse.json({ data: [] });
    }

    const where: string[] = ["i.stock <= i.low_stock_threshold", "p.status <> 'inactive'"];
    const bindings: string[] = [];
    if (allowedStoreId) {
      where.push("i.store_id = ?");
      bindings.push(allowedStoreId);
    }

    const [lowRowsRaw] = await db.$client.execute(
      `SELECT
        i.id AS inventory_id,
        i.product_id,
        i.variant_id,
        i.store_id,
        i.warehouse_id,
        i.stock,
        i.low_stock_threshold,
        p.title AS product_title,
        v.title AS variant_title,
        v.sku AS variant_sku,
        v.barcode AS variant_barcode,
        s.name AS store_name,
        s.warehouse_id AS store_warehouse_id,
        w.name AS warehouse_name
      FROM inventory i
      JOIN products p ON i.product_id = p.id
      LEFT JOIN product_variants v ON i.variant_id = v.id
      LEFT JOIN stores s ON i.store_id = s.id
      LEFT JOIN warehouses w ON i.warehouse_id = w.id
      WHERE ${where.join(" AND ")}
      ORDER BY (i.stock - i.low_stock_threshold) ASC, p.title ASC
      LIMIT 200`,
      bindings,
    );

    const lowRows = (lowRowsRaw || []) as LowStockRow[];
    if (lowRows.length === 0) {
      return NextResponse.json({ data: [] });
    }

    const transitSummary = await getSkuInTransitSummary({ allowedStoreId });
    const transitMap = new Map<string, number>();
    for (const row of transitSummary.by_sku || []) {
      const key = `${row.product_id}|${row.variant_id || ""}|${row.warehouse_id || ""}`;
      transitMap.set(key, (transitMap.get(key) || 0) + Number(row.in_transit_qty || 0));
    }

    const productIds = Array.from(new Set(lowRows.map((r) => r.product_id)));
    const placeholders = productIds.map(() => "?").join(",");
    const [quoteRowsRaw] = await db.$client.execute(
      `SELECT
        sp.id,
        sp.supplier_id,
        sup.name AS supplier_name,
        sup.code AS supplier_code,
        sp.product_id,
        sp.variant_id,
        sp.supplier_sku,
        sp.purchase_unit,
        sp.pack_size,
        sp.moq,
        sp.unit_price,
        sp.currency,
        sp.lead_time_days,
        sp.is_preferred
      FROM supplier_products sp
      JOIN suppliers sup ON sp.supplier_id = sup.id
      WHERE sp.product_id IN (${placeholders})
        AND sp.is_active = 1
        AND sup.is_active = 1
        AND (sp.effective_from IS NULL OR sp.effective_from <= NOW())
      ORDER BY sp.is_preferred DESC, CAST(sp.unit_price AS DECIMAL(12,2)) ASC`,
      productIds,
    );

    const quoteRows = (quoteRowsRaw || []) as QuoteRow[];
    const exactQuoteMap = new Map<string, QuoteRow>();
    const productQuoteMap = new Map<string, QuoteRow>();
    for (const q of quoteRows) {
      const exactKey = `${q.product_id}|${q.variant_id || ""}`;
      if (!exactQuoteMap.has(exactKey)) exactQuoteMap.set(exactKey, q);
      if (!q.variant_id && !productQuoteMap.has(q.product_id)) {
        productQuoteMap.set(q.product_id, q);
      }
    }

    const suggestions = lowRows.map((row) => {
      const resolvedWarehouseId = row.warehouse_id || row.store_warehouse_id || null;
      const exactTransitKey = `${row.product_id}|${row.variant_id || ""}|${resolvedWarehouseId || ""}`;
      const inTransitQty = transitMap.get(exactTransitKey) || 0;
      const threshold = Math.max(1, Number(row.low_stock_threshold || 0));
      const targetStock = Math.max(threshold * 2, threshold + 5);
      const netNeeded = Math.max(0, targetStock - Number(row.stock || 0) - inTransitQty);

      const quote =
        exactQuoteMap.get(`${row.product_id}|${row.variant_id || ""}`)
        || productQuoteMap.get(row.product_id)
        || null;

      const packSize = Math.max(1, Number(quote?.pack_size || 1));
      const moq = Math.max(1, Number(quote?.moq || 1));
      const suggestedPacks = netNeeded > 0 ? Math.max(moq, Math.ceil(netNeeded / packSize)) : 0;
      const suggestedUnits = suggestedPacks * packSize;

      return {
        inventory_id: row.inventory_id,
        product_id: row.product_id,
        variant_id: row.variant_id,
        product_title: row.product_title || row.product_id,
        variant_title: row.variant_title,
        variant_sku: row.variant_sku,
        store_id: row.store_id,
        warehouse_id: resolvedWarehouseId,
        location_label: [row.store_name, row.warehouse_name].filter(Boolean).join(" · ") || null,
        stock: Number(row.stock || 0),
        low_stock_threshold: Number(row.low_stock_threshold || 0),
        in_transit_qty: inTransitQty,
        target_stock: targetStock,
        net_needed: netNeeded,
        suggested_packs: suggestedPacks,
        suggested_units: suggestedUnits,
        preferred_quote: quote
          ? {
              id: quote.id,
              supplier_id: quote.supplier_id,
              supplier_name: quote.supplier_name,
              supplier_code: quote.supplier_code,
              supplier_sku: quote.supplier_sku,
              purchase_unit: quote.purchase_unit,
              pack_size: packSize,
              moq,
              unit_price: String(quote.unit_price),
              currency: String(quote.currency || "MZN").toUpperCase(),
              lead_time_days: quote.lead_time_days,
              is_preferred: Boolean(quote.is_preferred),
            }
          : null,
      };
    });

    return NextResponse.json({ data: suggestions });
  } catch (err) {
    return errorResponse(err);
  }
}

interface BatchReplenishmentItem {
  product_id: string;
  variant_id?: string | null;
  supplier_id: string;
  supplier_product_id?: string | null;
  supplier_sku?: string | null;
  warehouse_id?: string | null;
  purchase_unit?: string | null;
  pack_size?: number;
  purchase_qty: number;
  pack_price?: string | number;
  currency?: string | null;
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);

    const body = (await request.json().catch(() => ({}))) as {
      fallback_warehouse_id?: string | null;
      notes?: string | null;
      items?: BatchReplenishmentItem[];
    };

    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) {
      throw new ValidationError(API_MESSAGES.poItemsRequired);
    }

    if (IS_DEMO_MODE) {
      return NextResponse.json({ data: { created: [], errors: [] } }, { status: 201 });
    }

    const fallbackWarehouseId = body.fallback_warehouse_id ? String(body.fallback_warehouse_id).trim() : null;
    const notes = body.notes ? String(body.notes).trim() : null;

    // Group items by (supplier_id, location_id, currency) so each group becomes one clean Draft PO
    const groups = new Map<
      string,
      {
        supplier_id: string;
        location_id: string;
        currency: string;
        items: PurchaseOrderLineInput[];
      }
    >();

    for (const item of items) {
      const supplierId = String(item.supplier_id || "").trim();
      const locationId = String(item.warehouse_id || fallbackWarehouseId || "").trim();
      const qty = Number(item.purchase_qty);
      if (!supplierId || !locationId || !Number.isInteger(qty) || qty <= 0) {
        continue;
      }
      const currency = String(item.currency || "MZN").trim().toUpperCase() || "MZN";
      const key = `${supplierId}|${locationId}|${currency}`;
      const existing = groups.get(key) || { supplier_id: supplierId, location_id: locationId, currency, items: [] };
      existing.items.push({
        product_id: item.product_id,
        variant_id: item.variant_id || null,
        supplier_product_id: item.supplier_product_id || null,
        supplier_sku: item.supplier_sku || null,
        purchase_unit: item.purchase_unit || "unit",
        pack_size: item.pack_size || 1,
        purchase_qty: qty,
        pack_price: item.pack_price,
        currency,
      });
      groups.set(key, existing);
    }

    if (groups.size === 0) {
      throw new ValidationError(API_MESSAGES.poItemsRequired);
    }

    const created: Array<{
      id: string;
      number: string;
      supplier_id: string;
      currency: string;
      item_count: number;
    }> = [];
    const errors: Array<{ supplier_id: string; message: string }> = [];

    for (const group of groups.values()) {
      try {
        const res = await createWebPurchaseOrder(
          {
            supplier_id: group.supplier_id,
            location_id: group.location_id,
            status: "draft",
            currency: group.currency,
            notes: notes || "Generated from Smart Replenishment",
            idempotency_key: `repl-${randomUUID()}`,
            items: group.items,
          },
          { id: user.id, staffId: user.staffId, allowedStoreId },
        );
        const order = (res as { order?: { id?: string; number?: string; currency?: string } })?.order;
        if (order?.id) {
          created.push({
            id: order.id,
            number: order.number || order.id.slice(0, 8),
            supplier_id: group.supplier_id,
            currency: order.currency || group.currency,
            item_count: group.items.length,
          });
        }
      } catch (err) {
        errors.push({
          supplier_id: group.supplier_id,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return NextResponse.json({ data: { created, errors } }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
