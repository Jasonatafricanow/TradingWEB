import { NextRequest, NextResponse } from "next/server"
import { API_MESSAGES } from "@/lib/api-messages"
import { requireUser, errorResponse } from "@/services/auth/auth-middleware"
import {
  listAddresses,
  createAddress,
  updateAddress,
  deleteAddress,
  sanitizeCreateAddressInput,
  sanitizeUpdateAddressInput,
} from "@/services/address-service"

export async function GET(request: NextRequest) {
  try {
    const user = await requireUser(request)
    const result = await listAddresses(user.id)
    return NextResponse.json(result)
  } catch (err) { return errorResponse(err) }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request)
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: API_MESSAGES.invalidRequestBody }, { status: 400 })
    }
    const cleanInput = sanitizeCreateAddressInput(body)
    const data = await createAddress(user.id, cleanInput)
    return NextResponse.json({ data })
  } catch (err) { return errorResponse(err) }
}

export async function PUT(request: NextRequest) {
  try {
    const user = await requireUser(request)
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: API_MESSAGES.invalidRequestBody }, { status: 400 })
    }
    const rawId = (body as Record<string, unknown>).id
    if (typeof rawId !== "string" || !rawId.trim() || rawId.trim().length > 64) {
      return NextResponse.json({ error: "id is required" }, { status: 400 })
    }
    const cleanUpdates = sanitizeUpdateAddressInput(body)
    const data = await updateAddress(rawId.trim(), user.id, cleanUpdates)
    if (!data) {
      return NextResponse.json({ error: API_MESSAGES.addressNotFound }, { status: 404 })
    }
    return NextResponse.json({ data })
  } catch (err) { return errorResponse(err) }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await requireUser(request)
    const body = await request.json().catch(() => null)
    const rawId = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).id : undefined
    if (typeof rawId !== "string" || !rawId.trim() || rawId.trim().length > 64) {
      return NextResponse.json({ error: "id is required" }, { status: 400 })
    }
    await deleteAddress(rawId.trim(), user.id)
    return NextResponse.json({ success: true })
  } catch (err) { return errorResponse(err) }
}
