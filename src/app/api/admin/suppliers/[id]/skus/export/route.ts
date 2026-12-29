import { NextRequest } from "next/server";
import { createCsvResponse } from "@/lib/csv";
import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { listSupplierSkus } from "@/services/admin/supplier-sourcing-service";
import { logActionSafely } from "@/services/admin/audit-service";

const HEADERS = [
  "Product",
  "Variant",
  "SKU",
  "Supplier SKU",
  "Purchase Unit",
  "Pack Size",
  "Pack Price",
  "Base Unit Price",
  "Currency",
  "MOQ",
  "Lead Time Days",
  "Preferred",
  "Active",
  "Effective From",
];

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const { id } = await params;

    let resolvedCode = id.slice(0, 8);
    const fetchPage = async (offset: number, limit: number) => {
      const result = await listSupplierSkus(id, undefined, { offset, limit });
      if (result.supplier?.code) {
        resolvedCode = result.supplier.code;
      }
      const items = result.items || [];
      return items.map((q) => [
        q.product_title,
        q.variant_title || "",
        q.variant_sku || "",
        q.supplier_sku || "",
        q.purchase_unit,
        q.pack_size,
        q.unit_price,
        q.base_unit_price.toFixed(2),
        q.currency,
        q.moq,
        q.lead_time_days ?? "",
        q.is_preferred ? "yes" : "no",
        q.is_active ? "yes" : "no",
        q.effective_from ? new Date(q.effective_from).toISOString().slice(0, 10) : "",
      ]);
    };

    const response = await createCsvResponse(HEADERS, fetchPage, {
      filename: `supplier-quotes-${resolvedCode}.csv`,
      bom: true,
      onFirstPageReady: (firstPageCount) =>
        logActionSafely({
          userId: user.id,
          action: "supplier.skus_export",
          entityType: "supplier",
          entityId: id,
          details: { first_page_count: firstPageCount },
        }),
    });
    response.headers.set(
      "Content-Disposition",
      `attachment; filename="supplier-quotes-${resolvedCode}.csv"`,
    );
    return response;
  } catch (err) {
    return errorResponse(err);
  }
}
