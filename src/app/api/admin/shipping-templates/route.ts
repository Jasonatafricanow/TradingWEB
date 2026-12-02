import { NextRequest, NextResponse } from "next/server"
import { API_MESSAGES } from "@/lib/api-messages"
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { listShippingTemplates, createShippingTemplate } from "@/services/admin/shipping-template-service"

const ALLOWED_TYPES = new Set(["flat", "weight_based", "price_based", "free_shipping"])

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const { searchParams } = new URL(request.url)
    const activeOnly = searchParams.get("active") === "true"
    const data = await listShippingTemplates(activeOnly)
    return NextResponse.json({ data })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const body = await request.json()
    const name = typeof body?.name === "string" ? body.name.trim() : ""
    const type = typeof body?.type === "string" ? body.type : "flat"
    if (!name || !ALLOWED_TYPES.has(type) || body?.base_rate === undefined || body?.base_rate === null || body?.base_rate === "") {
      return NextResponse.json({ error: API_MESSAGES.shippingTemplateInvalid }, { status: 400 })
    }
    const data = await createShippingTemplate({ ...body, name, type })
    return NextResponse.json({ data }, { status: 201 })
  } catch (err) {
    return errorResponse(err)
  }
}