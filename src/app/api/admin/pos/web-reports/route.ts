import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { posApiErrorResponse } from "@/services/admin/pos-api-response";
import { PosApiError } from "@/services/admin/pos-errors";
import { getPosRangeReport, parsePosReportQuery } from "@/services/admin/pos-report-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const query = parsePosReportQuery(new URL(request.url));
    const storeId = query.storeId || allowedStoreId || "";
    if (!storeId) {
      throw new PosApiError("REPORT_STORE_REQUIRED", "store_id is required", 400);
    }
    if (allowedStoreId !== null && allowedStoreId !== storeId) {
      throw new AuthError("Store access denied", 403);
    }
    const data = await getPosRangeReport({
      operator: {
        accountUserId: user.id,
        staffId: user.staffId || user.id,
        storeId,
        deviceId: "web-admin",
        permissions: [],
      },
      query: { ...query, storeId },
    });
    return NextResponse.json({ data });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
