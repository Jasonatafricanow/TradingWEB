import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import { getCustomerDetail } from "@/services/admin/customer-service"
import { API_MESSAGES } from "@/lib/api-messages"

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const user = await requireUser(request);
    const storeId = await resolveStaffStoreScope(user);
    const { id } = await params
    const data = await getCustomerDetail(id, { storeId })
    if (!data) {
      return NextResponse.json({ error: API_MESSAGES.userNotFound }, { status: 404 })
    }
    return NextResponse.json({ data })
  } catch (err) { return errorResponse(err) }
}
