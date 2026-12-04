import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { searchPosCatalog } from "@/services/admin/pos-service";

// GET /api/admin/pos/catalog?q=&store_id= — POS 商品搜索(名称/SKU)
export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "manager", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const q = request.nextUrl.searchParams.get("q") || "";
    const requestedStoreId = request.nextUrl.searchParams.get("store_id")?.trim() || undefined;
    if (allowedStoreId !== null && requestedStoreId && requestedStoreId !== allowedStoreId) {
      throw new AuthError("Store access denied", 403);
    }
    const effectiveStoreId = allowedStoreId ?? requestedStoreId;
    const data = await searchPosCatalog(q, effectiveStoreId);
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}
