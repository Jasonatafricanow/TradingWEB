import { NextRequest } from "next/server";
import { createCsvResponse } from "@/lib/csv";
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { listShipments } from "@/services/admin/shipment-service";
import { logActionSafely } from "@/services/admin/audit-service";

const SHIPMENT_HEADERS = [
  "Shipment ID",
  "Order No",
  "Order ID",
  "Status",
  "Carrier",
  "Tracking Number",
  "Shipping Method",
  "Store",
  "Shipped At",
  "Delivered At",
  "Created At",
];

interface ShipmentRow {
  id: string;
  order_id: string;
  status: string;
  carrier?: string | null;
  tracking_number?: string | null;
  shipping_method?: string | null;
  shipped_at?: string | Date | null;
  delivered_at?: string | Date | null;
  created_at?: string | Date | null;
  order?: { order_no?: string | null } | null;
  orders?: { order_no?: string | null } | null;
  store?: { name?: string | null } | null;
  stores?: { name?: string | null } | null;
}

function fmtIso(val: unknown): string {
  if (!val) return "";
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const statusFilter = request.nextUrl.searchParams.get("status") || "all";

    const fetchPage = async (offset: number, limit: number) => {
      const result = await listShipments(allowedStoreId, {
        status: statusFilter,
        offset,
        limit,
      });
      if (result.error) throw result.error;
      const rows = (result.data || []) as unknown as ShipmentRow[];
      return rows.map((s) => [
        s.id,
        s.order?.order_no || s.orders?.order_no || "",
        s.order_id,
        s.status,
        s.carrier || "",
        s.tracking_number || "",
        s.shipping_method || "",
        s.store?.name || s.stores?.name || "",
        fmtIso(s.shipped_at),
        fmtIso(s.delivered_at),
        fmtIso(s.created_at),
      ]);
    };

    return await createCsvResponse(SHIPMENT_HEADERS, fetchPage, {
      filename: "shipments-export.csv",
      bom: true,
      onFirstPageReady: (firstPageCount) =>
        logActionSafely({
          userId: user.id,
          action: "shipment.export",
          entityType: "shipment",
          details: { status: statusFilter, first_page_count: firstPageCount, store_id: allowedStoreId },
        }),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
