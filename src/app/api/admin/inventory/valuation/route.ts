import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { db } from "@/lib/db";
import { IS_DEMO_MODE } from "@/config/constants";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);

    if (IS_DEMO_MODE) {
      return NextResponse.json({
        data: {
          total_units: 0,
          total_cost_value: 0,
          total_retail_value: 0,
          missing_cost_skus: 0,
          by_location: [],
        },
      });
    }

    const storeWhere = allowedStoreId ? "WHERE i.store_id = ?" : "";
    const params = allowedStoreId ? [allowedStoreId] : [];

    const [rows] = await db.$client.execute(
      `SELECT
        i.stock,
        i.store_id,
        i.warehouse_id,
        COALESCE(s.name, w.name, 'Unattributed') AS location_name,
        COALESCE(v.cost, p.cost_price) AS unit_cost,
        COALESCE(v.price, p.price, 0) AS unit_price
       FROM inventory i
       LEFT JOIN products p ON p.id = i.product_id
       LEFT JOIN product_variants v ON v.id = i.variant_id
       LEFT JOIN stores s ON s.id = i.store_id
       LEFT JOIN warehouses w ON w.id = i.warehouse_id
       ${storeWhere}`,
      params,
    );

    let totalUnits = 0;
    let totalCostValue = 0;
    let totalRetailValue = 0;
    let missingCostSkus = 0;
    const byLocation = new Map<string, { location_name: string; units: number; cost_value: number; retail_value: number }>();

    for (const r of (rows as Record<string, unknown>[]) || []) {
      const units = Math.max(0, Number(r.stock || 0));
      if (units <= 0) continue;
      const hasCost = r.unit_cost !== null && r.unit_cost !== undefined && Number(r.unit_cost) > 0;
      const unitCost = hasCost ? Number(r.unit_cost) : 0;
      const unitPrice = Math.max(0, Number(r.unit_price || 0));
      if (!hasCost) missingCostSkus += 1;

      const costVal = units * unitCost;
      const retailVal = units * unitPrice;
      totalUnits += units;
      totalCostValue += costVal;
      totalRetailValue += retailVal;

      const locKey = `${r.store_id || ""}|${r.warehouse_id || ""}`;
      const locName = String(r.location_name || "Unattributed");
      const prev = byLocation.get(locKey);
      if (prev) {
        prev.units += units;
        prev.cost_value += costVal;
        prev.retail_value += retailVal;
      } else {
        byLocation.set(locKey, {
          location_name: locName,
          units,
          cost_value: costVal,
          retail_value: retailVal,
        });
      }
    }

    const round2 = (n: number) => Math.round(n * 100) / 100;
    return NextResponse.json({
      data: {
        total_units: totalUnits,
        total_cost_value: round2(totalCostValue),
        total_retail_value: round2(totalRetailValue),
        missing_cost_skus: missingCostSkus,
        by_location: Array.from(byLocation.values())
          .map((loc) => ({
            ...loc,
            cost_value: round2(loc.cost_value),
            retail_value: round2(loc.retail_value),
          }))
          .sort((a, b) => b.retail_value - a.retail_value),
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
