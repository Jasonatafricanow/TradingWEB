import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { searchAdminEntities } from "@/services/admin/global-search-service";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const sp =
      "nextUrl" in request && request.nextUrl
        ? request.nextUrl.searchParams
        : new URL(request.url).searchParams;
    const q = (sp.get("q") || "").trim().slice(0, 120);
    const data = await searchAdminEntities({
      q,
      role: user.role,
      storeId: allowedStoreId,
    });
    return NextResponse.json({ data });
  } catch (error) {
    return errorResponse(error);
  }
}
