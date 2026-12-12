import { NextRequest, NextResponse } from "next/server"
import { AuthError, requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { NotFoundError } from "@/lib/errors"
import { IS_DEMO_MODE } from "@/config/constants"
import { loadManagerGrant } from "@/services/admin/role-permissions-service"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import { logActionSafely } from "@/services/admin/audit-service"
import { parseStoreMetadata } from "@/services/admin/pos-store-config"
import {
  getStore,
  updateStore,
  deleteStore,
  SENSITIVE_STORE_METADATA_KEYS,
} from "@/services/admin/store-service"

async function requireStoreReadAccess(request: NextRequest) {
  const user = await requireUser(request)
  const hasStaffIdentity = Boolean(user.staffId) || (IS_DEMO_MODE && process.env.NODE_ENV !== "production")
  if (!hasStaffIdentity || !user.role) {
    throw new AuthError("Insufficient permissions", 403)
  }
  if (user.role === "admin") {
    return { user, allowedStoreId: null as string | null }
  }
  if (user.role === "operator") {
    const allowedStoreId = await resolveStaffStoreScope(user)
    return { user, allowedStoreId }
  }
  if (user.role === "manager") {
    const grant = await loadManagerGrant()
    if (!grant.all && !grant.sections.includes("stores") && !grant.sections.includes("pos")) {
      throw new AuthError("Insufficient permissions", 403)
    }
    const allowedStoreId = await resolveStaffStoreScope(user)
    return { user, allowedStoreId }
  }
  throw new AuthError("Insufficient permissions", 403)
}

function sanitizeNonAdminStoreUpdate(
  body: Record<string, unknown>,
  existingMetadata: unknown,
): Record<string, unknown> {
  if (body.metadata === undefined) return body
  if (body.metadata === null || typeof body.metadata !== "object" || Array.isArray(body.metadata)) {
    throw new AuthError("Only admins can modify sensitive store POS configuration", 403)
  }
  const incoming = body.metadata as Record<string, unknown>
  for (const key of SENSITIVE_STORE_METADATA_KEYS) {
    if (Object.prototype.hasOwnProperty.call(incoming, key)) {
      throw new AuthError(`Only admins can modify store metadata.${key}`, 403)
    }
  }
  const merged = {
    ...parseStoreMetadata(existingMetadata),
    ...incoming,
  }
  return { ...body, metadata: merged }
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { allowedStoreId } = await requireStoreReadAccess(request)
    const { id } = await params
    if (allowedStoreId !== null && allowedStoreId !== id) {
      throw new AuthError("Store access denied", 403)
    }
    const result = await getStore(id)
    if (!result.data) return NextResponse.json({ error: "store not found" }, { status: 404 })
    return NextResponse.json(result)
  } catch (err) { return errorResponse(err) }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireStaffRole(request, ["admin", "operator"])
    const user = await requireUser(request)
    const allowedStoreId = await resolveStaffStoreScope(user)
    const { id } = await params
    if (allowedStoreId !== null && allowedStoreId !== id) {
      throw new AuthError("Store access denied", 403)
    }
    const existing = await getStore(id)
    if (existing.error) throw existing.error
    if (!existing.data) throw new NotFoundError("Store not found")

    const body = await request.json() as Record<string, unknown>
    const payload = user.role === "admin"
      ? body
      : sanitizeNonAdminStoreUpdate(body, existing.data.metadata)
    const data = await updateStore(id, payload)
    await logActionSafely({
      userId: user.id,
      action: "store.update",
      entityType: "store",
      entityId: id,
      details: { status: payload.status ?? existing.data.status },
    })
    return NextResponse.json({ data })
  } catch (err) { return errorResponse(err) }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireStaffRole(request, ["admin"])
    const user = await requireUser(request)
    if (user.role !== "admin") {
      throw new AuthError("Admin role required", 403)
    }
    const { id } = await params
    const data = await deleteStore(id)
    await logActionSafely({
      userId: user.id,
      action: "store.delete",
      entityType: "store",
      entityId: id,
    })
    return NextResponse.json({ data })
  } catch (err) { return errorResponse(err) }
}
