import { NextResponse } from "next/server"
import { AuthError, requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import { logActionSafely } from "@/services/admin/audit-service"
import { listAbandonedCarts, triggerAbandonedCartCheck } from "@/services/notifications/abandoned-cart-service"

// GET /api/admin/abandoned-carts?page=&pageSize=&search=&recovered=
export async function GET(request: Request) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"])
    const user = await requireUser(request)
    const storeId = await resolveStaffStoreScope(user)
    const url = new URL(request.url);
    const search = url.searchParams.get("search")?.trim();
    const recoveredParam = url.searchParams.get("recovered");
    const result = await listAbandonedCarts({
      page: Number(url.searchParams.get("page")) || 1,
      pageSize: Number(url.searchParams.get("pageSize")) || 50,
      search: search || undefined,
      recovered: recoveredParam === "true" ? true : recoveredParam === "false" ? false : undefined,
      storeId,
    })
    return NextResponse.json(result)
  } catch (err) {
    return errorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    await requireStaffRole(request, ["admin", "operator"])
    const user = await requireUser(request)
    const storeId = await resolveStaffStoreScope(user)
    if (storeId !== null) {
      throw new AuthError("Store-scoped staff cannot trigger global abandoned-cart reminders", 403)
    }
    const results = await triggerAbandonedCartCheck()
    await logActionSafely({
      userId: user.id,
      action: "abandoned_cart.trigger_reminders",
      entityType: "abandoned_cart",
      details: { processed: results.processed },
    })
    return NextResponse.json({ processed: results.processed, results })
  } catch (err) {
    return errorResponse(err)
  }
}
