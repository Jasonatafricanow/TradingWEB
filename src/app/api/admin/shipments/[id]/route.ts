import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import { getShipment, updateShipment, addTrackingEvent } from "@/services/admin/shipment-service"
import { logActionSafely } from "@/services/admin/audit-service"

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params
    const result = await getShipment(id, allowedStoreId)
    if (!result.data) return NextResponse.json({ error: "shipment not found" }, { status: 404 })
    return NextResponse.json(result)
  } catch (err) { return errorResponse(err) }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params
    const body = await request.json()
    const data = await updateShipment(id, body, allowedStoreId)
    await logActionSafely({
      userId: user.id,
      action: "shipment.update",
      entityType: "shipment",
      entityId: id,
      details: { status: body.status ?? null, tracking_number: body.tracking_number ?? null },
    })
    return NextResponse.json({ data })
  } catch (err) { return errorResponse(err) }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params
    const body = await request.json()
    if (body.action === 'tracking_event') {
      const data = await addTrackingEvent(id, body.event, allowedStoreId)
      await logActionSafely({
        userId: user.id,
        action: "shipment.tracking_event",
        entityType: "shipment",
        entityId: id,
        details: { status: body.event?.status ?? null, location: body.event?.location ?? null },
      })
      return NextResponse.json({ data })
    }
    return NextResponse.json({ error: "unknown action" }, { status: 400 })
  } catch (err) { return errorResponse(err) }
}
