import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import {
  getSalesSummary,
  getProductSalesRank,
  getRevenueTrend,
  getChannelBreakdown,
  getDeadStockItems,
  exportSalesCsv,
} from "@/services/admin/sales-service"
import { toCsv } from "@/lib/csv"

const CSV_UTF8_BOM = String.fromCharCode(0xfeff)

// GET /api/admin/sales
export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request)
    const storeId = await resolveStaffStoreScope(user)
    const parsedDays = parseInt(request.nextUrl.searchParams.get("days") || "30", 10)
    const days = Number.isFinite(parsedDays) && parsedDays > 0 ? Math.min(parsedDays, 365) : 30
    const format = request.nextUrl.searchParams.get("format")

    // CSV export: raw CSV text body (BOM prefix so Excel detects UTF-8)
    if (format === "csv") {
      const csv = await exportSalesCsv(days, storeId)
      return new NextResponse(CSV_UTF8_BOM + csv, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="sales_rank_${days}d.csv"`,
        },
      })
    }

    if (format === "dead_stock_csv") {
      const items = await getDeadStockItems(days, 200, storeId)
      const csv = toCsv([
        ["Product", "Variant", "SKU", "Stock Units", "Unit Cost", "Tied-Up Cost", "Retail Value", "Last Sold At"],
        ...items.map((i) => [
          i.product_title,
          i.variant_title || "",
          i.sku || "",
          i.stock_units,
          i.unit_cost.toFixed(2),
          i.tied_up_cost.toFixed(2),
          i.retail_value.toFixed(2),
          i.last_sold_at || "",
        ]),
      ])
      return new NextResponse(CSV_UTF8_BOM + csv, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="dead_stock_${days}d.csv"`,
        },
      })
    }

    const [summary, productRanks, revenueTrend, channelBreakdown, deadStock] = await Promise.all([
      getSalesSummary(days, storeId),
      getProductSalesRank(days, 50, storeId),
      getRevenueTrend(days, storeId),
      getChannelBreakdown(days, storeId),
      getDeadStockItems(days, 50, storeId),
    ])

    return NextResponse.json({
      data: { summary, productRanks, revenueTrend, channelBreakdown, deadStock },
    })
  } catch (err) {
    return errorResponse(err)
  }
}
