import { NextRequest } from "next/server";
import { createCsvResponse } from "@/lib/csv";
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import {
  assertInventoryLocationInStoreScope,
  listTransactions,
} from "@/services/admin/inventory-service";
import { logActionSafely } from "@/services/admin/audit-service";
import { ForbiddenError } from "@/lib/errors";
import { API_MESSAGES } from "@/lib/api-messages";

const TX_EXPORT_HEADERS = [
  "Time",
  "Type",
  "Product",
  "Variant",
  "SKU",
  "Location",
  "Quantity",
  "Before Stock",
  "After Stock",
  "Reference Type",
  "Reference ID",
  "Operator",
  "Note",
];

interface TxExportRow {
  created_at?: string | Date | null;
  type?: string | null;
  product_title?: string | null;
  product_id?: string | null;
  variant_title?: string | null;
  variant_sku?: string | null;
  warehouse_name?: string | null;
  store_name?: string | null;
  quantity?: number | null;
  before_stock?: number | null;
  after_stock?: number | null;
  reference_type?: string | null;
  reference_id?: string | null;
  operator_name?: string | null;
  note?: string | null;
}

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const params = request.nextUrl.searchParams;

    let warehouseId = params.has("warehouse_id") ? (params.get("warehouse_id") || null) : undefined;
    let storeId = params.has("store_id") ? (params.get("store_id") || null) : undefined;
    let unattributedOnly = params.get("unattributed_only") === "true";
    const locationParam = params.get("location");
    if (locationParam && locationParam !== "all") {
      if (locationParam.startsWith("warehouse:")) warehouseId = locationParam.slice("warehouse:".length);
      else if (locationParam.startsWith("store:")) storeId = locationParam.slice("store:".length);
      else if (locationParam === "unattributed") unattributedOnly = true;
    }

    if (allowedStoreId && unattributedOnly) {
      throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
    }

    const scoped = await assertInventoryLocationInStoreScope({ storeId, warehouseId }, allowedStoreId);
    const type = params.get("type") || undefined;
    const referenceType = params.get("reference_type") || undefined;
    const from = params.get("from") || undefined;
    const to = params.get("to") || undefined;
    const search = params.get("search") || undefined;

    const productId = params.get("product_id") || undefined;

    const mapRow = (row: TxExportRow): unknown[] => {
      const ts = row.created_at instanceof Date
        ? row.created_at.toISOString()
        : row.created_at ? String(row.created_at) : "";
      const loc = [row.store_name, row.warehouse_name].filter(Boolean).join(" / ") || "";
      return [
        ts,
        row.type || "",
        row.product_title || row.product_id || "",
        row.variant_title || "",
        row.variant_sku || "",
        loc,
        Number(row.quantity ?? 0),
        Number(row.before_stock ?? 0),
        Number(row.after_stock ?? 0),
        row.reference_type || "",
        row.reference_id || "",
        row.operator_name || "",
        row.note || "",
      ];
    };

    const fetchPage = async (offset: number, limit: number) => {
      const result = await listTransactions(
        productId,
        undefined,
        {
          warehouseId: scoped.warehouseId,
          storeId: scoped.storeId,
          unattributedOnly: allowedStoreId ? false : unattributedOnly,
          type,
          referenceType,
          from,
          to,
          search,
          offset,
          limit,
        },
        limit,
      );
      if (result.error) throw result.error;
      return ((result.data || []) as TxExportRow[]).map(mapRow);
    };

    return await createCsvResponse(TX_EXPORT_HEADERS, fetchPage, {
      filename: "inventory-movements.csv",
      bom: true,
      onFirstPageReady: (firstPageCount) =>
        logActionSafely({
          userId: user.id,
          action: "inventory.transactions_export",
          entityType: "inventory_transactions",
          details: {
            type: type || "all",
            from: from || null,
            to: to || null,
            first_page_count: firstPageCount,
            store_id: allowedStoreId,
          },
        }),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
