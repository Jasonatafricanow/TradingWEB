import { NextRequest, NextResponse } from "next/server"
import { API_MESSAGES } from "@/lib/api-messages"
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { getShippingTemplate, updateShippingTemplate, deleteShippingTemplate } from "@/services/admin/shipping-template-service"

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const { id } = await params
    const data = await getShippingTemplate(id)
    if (!data) return NextResponse.json({ error: API_MESSAGES.shippingTemplateNotFound }, { status: 404 })
    return NextResponse.json({ data })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const { id } = await params
    const body = await request.json()
    const data = await updateShippingTemplate(id, body)
    if (!data) return NextResponse.json({ error: API_MESSAGES.shippingTemplateNotFound }, { status: 404 })
    return NextResponse.json({ data })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const { id } = await params
    await deleteShippingTemplate(id)
    return NextResponse.json({ success: true })
  } catch (err) {
    return errorResponse(err)
  }
}