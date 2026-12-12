import { NextRequest, NextResponse } from "next/server";
import { IS_DEMO_MODE } from "@/config/constants";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { createSupplier, listSuppliers } from "@/services/admin/supplier-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    if (IS_DEMO_MODE) return NextResponse.json({ data: [] });
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search") || undefined;
    const activeParam = searchParams.get("active");
    const active =
      activeParam === "true" ? true : activeParam === "false" ? false : undefined;

    const data = await listSuppliers({ search, active, allowedStoreId });
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request).catch(() => null);
    const body = await request.json();
    const data = await createSupplier(body, {
      id: user?.id ?? null,
      staffId: user?.staffId ?? null,
    });
    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
