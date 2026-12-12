import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { listWarehouses, createWarehouse, updateWarehouse } from "@/services/admin/warehouse-service"
import { logActionSafely } from "@/services/admin/audit-service"

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const params = new URL(request.url).searchParams;
    const type = params.get("type") || undefined;
    const includeStats = params.get("include_stats") === "true" || params.get("include_stats") === "1";
    const result = await listWarehouses(type || includeStats ? { type, includeStats } : undefined);
    return NextResponse.json(result);
  } catch (err) { return errorResponse(err) }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request).catch(() => null);
    const body = await request.json()
    if (!body.name) return NextResponse.json({ error: "name is required" }, { status: 400 })
    const data = await createWarehouse(body)
    await logActionSafely({
      userId: user?.staffId || user?.id || null,
      action: "warehouse.create",
      entityType: "warehouse",
      entityId: String((data as { id?: string })?.id || ""),
      details: { name: body.name, code: body.code ?? null },
    })
    return NextResponse.json({ data })
  } catch (err) { return errorResponse(err) }
}

export async function PUT(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request).catch(() => null);
    const body = await request.json()
    if (!body.id) return NextResponse.json({ error: "id is required" }, { status: 400 })
    const data = await updateWarehouse(body.id, body)
    await logActionSafely({
      userId: user?.staffId || user?.id || null,
      action: "warehouse.update",
      entityType: "warehouse",
      entityId: String(body.id),
      details: { name: body.name ?? null, is_active: body.is_active ?? null },
    })
    return NextResponse.json({ data })
  } catch (err) { return errorResponse(err) }
}
