import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { IS_DEMO_MODE } from "@/config/constants";
import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);

    const params = request.nextUrl.searchParams;
    const search = (params.get("search") || "").trim();
    const from = (params.get("from") || "").trim();
    const to = (params.get("to") || "").trim();
    const includeUnlabeled = params.get("include_unlabeled") === "true";
    const page = Math.max(1, Number.parseInt(params.get("page") || "1", 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(params.get("pageSize") || "25", 10) || 25));

    if (IS_DEMO_MODE) {
      return NextResponse.json({ data: [], total: 0, page, pageSize });
    }

    const where: string[] = [];
    const bindings: string[] = [];

    if (!includeUnlabeled) {
      where.push("ri.lot_number IS NOT NULL AND TRIM(ri.lot_number) <> ''");
    }
    if (allowedStoreId) {
      where.push("(po.store_id = ? OR r.store_id = ?)");
      bindings.push(allowedStoreId, allowedStoreId);
    }
    if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) {
      where.push("r.received_at >= ?");
      bindings.push(`${from} 00:00:00`);
    }
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
      where.push("r.received_at <= ?");
      bindings.push(`${to} 23:59:59`);
    }
    if (search) {
      const pattern = `%${search}%`;
      where.push(
        "(ri.lot_number LIKE ? OR po.number LIKE ? OR r.receipt_number LIKE ? OR p.title LIKE ? OR v.sku LIKE ? OR v.barcode LIKE ? OR sup.name LIKE ?)",
      );
      bindings.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern);
    }

    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const baseJoins = `
      FROM pos_purchase_receipt_items ri
      JOIN pos_purchase_receipts r ON ri.receipt_id = r.id
      JOIN pos_purchase_orders po ON r.purchase_order_id = po.id
      LEFT JOIN products p ON ri.product_id = p.id
      LEFT JOIN product_variants v ON ri.variant_id = v.id
      LEFT JOIN suppliers sup ON po.supplier_id = sup.id
      LEFT JOIN warehouses w ON r.warehouse_id = w.id
      LEFT JOIN stores s ON r.store_id = s.id
    `;

    const [countRows] = await db.$client.execute(
      `SELECT COUNT(*) AS cnt ${baseJoins} ${whereSql}`,
      bindings,
    );
    const total = Number((countRows as Array<{ cnt: number }>)[0]?.cnt || 0);

    const offset = (page - 1) * pageSize;
    const [rows] = await db.$client.execute(
      `SELECT
        ri.id,
        ri.lot_number,
        ri.product_id,
        ri.variant_id,
        ri.accepted_qty,
        ri.rejected_qty,
        ri.rejection_reason,
        ri.unit_cost,
        r.id AS receipt_id,
        r.receipt_number,
        r.received_at,
        po.id AS purchase_order_id,
        po.number AS po_number,
        po.currency,
        po.supplier_id,
        COALESCE(sup.name, po.supplier) AS supplier_name,
        p.title AS product_title,
        v.title AS variant_title,
        v.sku AS variant_sku,
        w.name AS warehouse_name,
        s.name AS store_name
      ${baseJoins}
      ${whereSql}
      ORDER BY r.received_at DESC
      LIMIT ? OFFSET ?`,
      [...bindings, String(pageSize), String(offset)],
    );

    return NextResponse.json({ data: rows || [], total, page, pageSize });
  } catch (err) {
    return errorResponse(err);
  }
}
