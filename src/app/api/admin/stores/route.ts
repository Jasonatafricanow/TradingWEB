import { NextRequest, NextResponse } from "next/server"
import { AuthError, requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { NotFoundError } from "@/lib/errors"
import { IS_DEMO_MODE } from "@/config/constants"
import { loadManagerGrant } from "@/services/admin/role-permissions-service"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import { logActionSafely } from "@/services/admin/audit-service"
import { parseStoreMetadata } from "@/services/admin/pos-store-config"
import {
  listStores,
  getStore,
  createStore,
  updateStore,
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

export async function GET(request: NextRequest) {
  try {
    const { allowedStoreId } = await requireStoreReadAccess(request)
    const result = await listStores(allowedStoreId)
    return NextResponse.json(result)
  } catch (err) { return errorResponse(err) }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"])
    const user = await requireUser(request)
    if (user.role !== "admin") {
      throw new AuthError("Admin role required", 403)
    }
    const body = await request.json()
    if (!body.name) return NextResponse.json({ error: "name is required" }, { status: 400 })
    const data = await createStore(body)
    await logActionSafely({
      userId: user.id,
      action: "store.create",
      entityType: "store",
      entityId: (data as { id?: string } | null)?.id,
      details: { name: body.name },
    })
    return NextResponse.json({ data })
  } catch (err) { return errorResponse(err) }
}

export async function PUT(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"])
    const user = await requireUser(request)
    const allowedStoreId = await resolveStaffStoreScope(user)
    const body = await request.json() as Record<string, unknown>
    const id = typeof body.id === "string" ? body.id.trim() : ""
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 })
    if (allowedStoreId !== null && allowedStoreId !== id) {
      throw new AuthError("Store access denied", 403)
    }
    const existing = await getStore(id)
    if (existing.error) throw existing.error
    if (!existing.data) throw new NotFoundError("Store not found")

    const payload = user.role === "admin"
      ? body
      : sanitizeNonAdminStoreUpdate(body, existing.data.metadata)
    const data = await updateStore(id, payload)
    return NextResponse.json({ data })
  } catch (err) { return errorResponse(err) }
}
