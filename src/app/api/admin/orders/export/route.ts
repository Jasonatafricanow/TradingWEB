import { NextRequest, NextResponse } from "next/server";
import { csvStream } from "@/lib/csv";
import { db } from "@/lib/db";
import { IS_DEMO_MODE } from "@/config/constants";
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { logActionSafely } from "@/services/admin/audit-service";
import { API_MESSAGES } from "@/lib/api-messages";
import { ORDER_VIEWS } from "@/services/admin/orders-service";

const ORDER_EXPORT_HEADERS = [
  "Order No",
  "Status",
  "Payment Status",
  "Fulfillment Status",
  "Currency",
  "Total Amount",
  "Discount Amount",
  "Shipping Cost",
  "Payment Method",
  "Source",
  "Buyer Name",
  "Buyer Email",
  "Buyer Phone",
  "Created At",
  "Paid At",
];

function mapOrderRow(row: Record<string, unknown>): unknown[] {
  const formatDate = (val: unknown) => {
    if (!val) return "";
    if (val instanceof Date) return val.toISOString();
    return String(val);
  };
  return [
    row.order_no ?? "",
    row.status ?? "",
    row.payment_status ?? "",
    row.fulfillment_status ?? "",
    row.currency ?? "USD",
    row.total_amount ?? "0.00",
    row.discount_amount ?? "0.00",
    row.shipping_cost ?? "0.00",
    row.payment_method ?? "",
    row.source ?? "web",
    row.buyer_name ?? "",
    row.buyer_email ?? "",
    row.buyer_phone ?? "",
    formatDate(row.created_at),
    formatDate(row.paid_at),
  ];
}

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const user = await requireUser(request);
    const storeId = await resolveStaffStoreScope(user);

    const { searchParams } = request.nextUrl;
    const status = searchParams.get("status") || "";
    const search = searchParams.get("search")?.trim() || "";
    const view = searchParams.get("view") || "";
    const dateFrom = searchParams.get("date_from") || "";
    const dateTo = searchParams.get("date_to") || "";
    const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;
    if (dateFrom && !isoDatePattern.test(dateFrom)) {
      return NextResponse.json({ error: API_MESSAGES.invalidDateFromFormat }, { status: 400 });
    }
    if (dateTo && !isoDatePattern.test(dateTo)) {
      return NextResponse.json({ error: API_MESSAGES.invalidDateToFormat }, { status: 400 });
    }

    await logActionSafely({
      userId: user.id,
      action: "order.export",
      entityType: "order",
      details: {
        status: status || "all",
        view: view || "all",
        date_from: dateFrom || null,
        date_to: dateTo || null,
        store_id: storeId,
      },
    });

    if (IS_DEMO_MODE) {
      const m = await import("@/lib/demo/commerce");
      let demoRows = m.demoListOrders(undefined, status && status !== "all" ? status : undefined) as unknown as Record<string, unknown>[];
      if (storeId) {
        demoRows = demoRows.filter((o) => String(o.store_id || "") === storeId);
      }
      if (search) {
        const q = search.toLowerCase();
        demoRows = demoRows.filter(
          (o) =>
            String(o.order_no || "").toLowerCase().includes(q)
            || String(o.buyer_email || "").toLowerCase().includes(q)
            || String(o.buyer_name || "").toLowerCase().includes(q),
        );
      }
      const fetchDemoPage = async (offset: number, limit: number) =>
        demoRows.slice(offset, offset + limit).map(mapOrderRow);
      return new NextResponse(csvStream(ORDER_EXPORT_HEADERS, fetchDemoPage, { bom: true }), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="orders-export.csv"`,
        },
      });
    }

    const conditions: string[] = [];
    const bindings: string[] = [];

    if (storeId) {
      conditions.push("o.store_id = ?");
      bindings.push(storeId);
    }
    if (view && view !== "all" && ORDER_VIEWS[view]) {
      conditions.push(`(${ORDER_VIEWS[view]})`);
    }
    if (status && status !== "all") {
      conditions.push("o.status = ?");
      bindings.push(status);
    }
    if (search) {
      conditions.push("(o.order_no LIKE ? OR o.buyer_email LIKE ? OR o.buyer_name LIKE ?)");
      const q = `%${search}%`;
      bindings.push(q, q, q);
    }
    if (dateFrom) {
      conditions.push("o.created_at >= ?");
      bindings.push(dateFrom);
    }
    if (dateTo) {
      conditions.push("o.created_at <= ?");
      bindings.push(`${dateTo} 23:59:59`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const fetchPage = async (offset: number, limit: number) => {
      const [rows] = await db.$client.execute(
        `SELECT o.order_no, o.status, o.payment_status, o.fulfillment_status, o.currency,
          o.total_amount, o.discount_amount, o.shipping_cost, o.payment_method, o.source,
          o.buyer_name, o.buyer_email, o.buyer_phone, o.created_at, o.paid_at
        FROM orders o ${whereClause}
        ORDER BY o.created_at ASC, o.id ASC
        LIMIT ${Math.trunc(limit)} OFFSET ${Math.trunc(offset)}`,
        bindings,
      );
      return ((rows as Record<string, unknown>[]) || []).map(mapOrderRow);
    };

    const suffix = dateFrom || dateTo ? `${dateFrom || "start"}-${dateTo || "end"}` : "all";
    return new NextResponse(csvStream(ORDER_EXPORT_HEADERS, fetchPage, { bom: true }), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="orders-${suffix}.csv"`,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
