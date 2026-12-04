import { NextRequest, NextResponse } from "next/server";

import { requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { posApiErrorResponse } from "@/services/admin/pos-api-response";
import { getPosBootstrap } from "@/services/admin/pos-bootstrap-service";
import { PosApiError } from "@/services/admin/pos-errors";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "manager", "operator"]);
    const user = await requireUser(request);
    const storeId = new URL(request.url).searchParams.get("store_id")?.trim();
    if (!storeId) return NextResponse.json({ error: { code: "STORE_ID_REQUIRED", message: "store_id is required", retryable: false, details: null } }, { status: 400 });
    const allowedStoreId = await resolveStaffStoreScope(user);
    if (allowedStoreId !== null && allowedStoreId !== storeId) {
      throw new PosApiError("FORBIDDEN", "Store access denied", 403);
    }
    const data = await getPosBootstrap(storeId);
    return NextResponse.json({ data });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
