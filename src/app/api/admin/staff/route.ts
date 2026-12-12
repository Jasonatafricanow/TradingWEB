import { NextRequest, NextResponse } from "next/server"
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware"
import { logActionSafely } from "@/services/admin/audit-service"
import { listStaff, createStaff, lookupUserByEmail } from "@/services/admin/staff-service"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import { getStore } from "@/services/admin/store-service"
import { API_MESSAGES } from "@/lib/api-messages"
import { NotFoundError, ValidationError } from "@/lib/errors"

const ALLOWED_ROLES = new Set(["admin", "manager", "operator", "support"])

// GET /api/admin/staff
export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ['admin']);
    const lookupEmail = request.nextUrl.searchParams.get("lookup_email");
    if (lookupEmail !== null) {
      const user = await lookupUserByEmail(lookupEmail);
      return NextResponse.json({ data: user });
    }
    const actor = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(actor);
    const result = await listStaff(allowedStoreId);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err)
  }
}

// POST /api/admin/staff
export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ['admin']);
    const actor = await requireUser(request)
    const allowedStoreId = await resolveStaffStoreScope(actor)
    const body = await request.json()
    const { name, email, role, phone, user_id, store_id } = body
    const normalizedName = typeof name === "string" ? name.trim().slice(0, 100) : ""
    const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase().slice(0, 255) : ""
    const normalizedPhone = typeof phone === "string" ? phone.trim().slice(0, 50) : undefined
    const normalizedRole = typeof role === "string" && ALLOWED_ROLES.has(role) ? role : "support"
    const normalizedUserId = typeof user_id === "string" && user_id.trim()
      ? user_id.trim().slice(0, 36)
      : undefined

    let requestedStoreId: string | null | undefined = undefined
    if (store_id !== undefined) {
      if (store_id === null) {
        requestedStoreId = null
      } else if (typeof store_id === "string" && store_id.trim().length > 0 && store_id.trim().length <= 36) {
        requestedStoreId = store_id.trim()
      } else {
        throw new ValidationError("store_id must be null or a non-empty string up to 36 characters")
      }
    }

    // A manager granted the staff section manages non-admin staff only.
    if (normalizedRole === "admin" && actor.role !== "admin") {
      return NextResponse.json({ error: API_MESSAGES.adminAccountsAdminOnly }, { status: 403 })
    }

    if (allowedStoreId !== null) {
      if (requestedStoreId === null || (typeof requestedStoreId === "string" && requestedStoreId !== allowedStoreId)) {
        return NextResponse.json({ error: API_MESSAGES.storeAccessDenied }, { status: 403 })
      }
    }

    const effectiveStoreId = allowedStoreId !== null ? allowedStoreId : (requestedStoreId ?? null)
    if (typeof effectiveStoreId === "string") {
      const store = await getStore(effectiveStoreId)
      if (store.error) throw store.error
      if (!store.data) throw new NotFoundError("Store not found")
      if (store.data.status !== "active") {
        throw new ValidationError("Cannot assign a non-active store")
      }
    }

    if (!normalizedName || !normalizedEmail || !normalizedEmail.includes("@")) {
      return NextResponse.json({ error: "name and email are required" }, { status: 400 })
    }

    const data = await createStaff({
      name: normalizedName,
      email: normalizedEmail,
      role: normalizedRole,
      phone: normalizedPhone,
      user_id: normalizedUserId,
      store_id: effectiveStoreId,
    })
    await logActionSafely({
      userId: actor.id,
      action: "staff.create",
      entityType: "staff",
      entityId: (data as { id?: string } | null)?.id,
      details: { email: normalizedEmail, role: normalizedRole, user_id: normalizedUserId ?? null, store_id: effectiveStoreId },
    })
    return NextResponse.json({ data })
  } catch (err) {
    if (err instanceof Error && (
      err.message.includes("已被注册")
      || err.message.includes("已绑定其他员工")
    )) {
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    if (err instanceof Error && (
      err.message.includes("绑定用户")
      || err.message.includes("员工邮箱必须与绑定用户邮箱一致")
    )) {
      return NextResponse.json({ error: err.message }, { status: 400 })
    }
    return errorResponse(err)
  }
}