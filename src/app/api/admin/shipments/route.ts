import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import { listShipments, createShipment } from "@/services/admin/shipment-service"
import { logActionSafely } from "@/services/admin/audit-service"

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const result = await listShipments(allowedStoreId)
    return NextResponse.json(result)
  } catch (err) { return errorResponse(err) }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const body = await request.json()
    if (!body.order_id) return NextResponse.json({ error: "order_id is required" }, { status: 400 })
    const data = await createShipment(body, allowedStoreId)
    await logActionSafely({
      userId: user.id,
      action: "shipment.create",
      entityType: "shipment",
      entityId: (data as { id?: string } | null)?.id,
      details: { order_id: body.order_id, carrier: body.carrier ?? null, tracking_number: body.tracking_number ?? null },
    })
    return NextResponse.json({ data })
  } catch (err) { return errorResponse(err) }
}
