import { NextRequest, NextResponse } from "next/server";
import { IS_DEMO_MODE } from "@/config/constants";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { searchAdminEntities } from "@/services/admin/global-search-service";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const user = await requireUser(request);
    const sp =
      "nextUrl" in request && request.nextUrl
        ? request.nextUrl.searchParams
        : new URL(request.url).searchParams;
    const q = (sp.get("q") || "").trim().slice(0, 120);
    if (IS_DEMO_MODE) {
      if (!q) return NextResponse.json({ data: [] });
      const { DEMO_PRODUCTS } = await import("@/lib/demo/catalog");
      const low = q.toLowerCase();
      const hits = DEMO_PRODUCTS
        .filter((p) =>
          [p.title, p.title_en, p.type]
            .filter(Boolean)
            .some((s) => String(s).toLowerCase().includes(low)),
        )
        .slice(0, 5)
        .map((p) => ({
          kind: "product",
          id: p.id,
          title: p.title,
          subtitle: p.title_en || p.type || p.id,
          badge: "product",
          href: `/admin/products?search=${encodeURIComponent(p.title)}`,
        }));
      return NextResponse.json({ data: hits });
    }
    const allowedStoreId = await resolveStaffStoreScope(user);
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
