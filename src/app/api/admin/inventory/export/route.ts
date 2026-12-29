import { NextRequest } from "next/server";
import { createCsvResponse } from "@/lib/csv";
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { assertInventoryLocationInStoreScope, listInventory } from "@/services/admin/inventory-service";
import { logActionSafely } from "@/services/admin/audit-service";

const INVENTORY_EXPORT_HEADERS = [
  "Product",
  "Variant",
  "SKU",
  "Barcode",
  "Location",
  "Stock",
  "Low Stock Threshold",
  "Status",
  "Updated At",
];

interface InventoryExportItem {
  stock: number;
  low_stock_threshold: number;
  updated_at?: string | Date | null;
  store_id?: string | null;
  warehouse_id?: string | null;
  location_label?: string | null;
  products?: { title?: string | null; title_en?: string | null } | null;
  variants?: { title?: string | null; sku?: string | null; barcode?: string | null } | null;
  stores?: { name?: string | null } | null;
  warehouses?: { name?: string | null } | null;
}

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { searchParams } = request.nextUrl;

    const location = searchParams.get("location") || "all";
    const lowStockOnly = searchParams.get("low_stock_only") === "true";
    const search = (searchParams.get("search") || "").trim().toLowerCase();

    let requestedStoreId: string | null | undefined;
    let requestedWarehouseId: string | null | undefined;
    if (location.startsWith("store:")) {
      requestedStoreId = location.slice("store:".length);
    } else if (location.startsWith("warehouse:")) {
      requestedWarehouseId = location.slice("warehouse:".length);
    } else if (location === "unattributed") {
      requestedStoreId = null;
      requestedWarehouseId = null;
    }

    const scoped = await assertInventoryLocationInStoreScope(
      { storeId: requestedStoreId, warehouseId: requestedWarehouseId },
      allowedStoreId,
    );

    const mapRow = (item: InventoryExportItem): unknown[] => {
      const stock = Number(item.stock || 0);
      const threshold = Number(item.low_stock_threshold || 0);
      const status = stock <= 0 ? "out_of_stock" : stock <= threshold ? "low_stock" : "ok";
      const updated = item.updated_at instanceof Date
        ? item.updated_at.toISOString()
        : item.updated_at
          ? String(item.updated_at)
          : "";
      return [
        item.products?.title || "",
        item.variants?.title || "",
        item.variants?.sku || "",
        item.variants?.barcode || "",
        item.location_label || "",
        stock,
        threshold,
        status,
        updated,
      ];
    };

    const fetchPage = async (offset: number, limit: number) => {
      const result = await listInventory({
        storeId: scoped.storeId,
        warehouseId: scoped.warehouseId,
        lowStockOnly,
        search: search || undefined,
        offset,
        limit,
      });
      if (result.error) throw result.error;
      const pageItems = (result.data || []) as unknown as InventoryExportItem[];
      return pageItems.map(mapRow);
    };

    return await createCsvResponse(INVENTORY_EXPORT_HEADERS, fetchPage, {
      filename: "inventory-export.csv",
      bom: true,
      onFirstPageReady: (firstPageCount) =>
        logActionSafely({
          userId: user.id,
          action: "inventory.export",
          entityType: "inventory",
          details: {
            location,
            low_stock_only: lowStockOnly,
            first_page_count: firstPageCount,
            store_id: allowedStoreId,
          },
        }),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
